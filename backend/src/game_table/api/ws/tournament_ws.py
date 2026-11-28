"""Authenticated scheduling API. Account IDs always come from verified tokens."""
from asyncio import Lock, create_task, sleep, to_thread
from collections import Counter
from copy import deepcopy
from random import Random
from time import monotonic, time
from uuid import uuid4

from game_table.tournament.competition import Competition, Result, Assignment
from game_table.tournament.rules import TournamentRules
from game_table.tournament.snapshot import encode, decode
from dataclasses import asdict
from game_table.api.ws.errors import error_response


def register_tournament_events(sio, accounts, tournaments, auth, tables=None):
    async def request(data, operation):
        try:
            if accounts is None or tournaments is None or auth is None:
                raise RuntimeError('Tournaments are not configured.')
            payload = data or {}
            def run():
                identity = auth.verify_token(payload.get('token'))
                account = accounts.find_by_auth_identity(identity.provider, identity.subject)
                if account is None:
                    raise PermissionError('Account does not exist.')
                return operation(account.id, payload)
            return await to_thread(run)
        except Exception as exc:
            return error_response(exc)

    scheduling_lock = Lock()
    competitions = {}
    viewers = {}
    attempts = {}
    timers = set()
    round_tables = {}
    tournament_tables = {}
    retired_tables = {}
    assignment_deadlines = {}
    revisions = {}
    durable_snapshots = {}

    def stored_summary(tournament_id):
        load = getattr(tournaments.repository, 'competition_summary', None)
        return load(tournament_id) if load else None

    def view(tournament, account):
        event = competitions.get(tournament['id'])
        scheduled = (event.stage if event else tournament.get('stage', 'scheduled')) == 'scheduled'
        checked = event.ready if event and scheduled else set(event.players) if event else set()
        late = bool(event and event.stage == 'qualification' and event.round == 1 and not event.queue.complete and account not in event.players)
        tournament.update(check_in_opens_at=tournament['scheduled_at'] - 5 * 60_000,
                          check_in_open=(scheduled and tournaments.clock() >= tournament['scheduled_at'] - 5 * 60_000) or late,
                          checked_in=account in checked, checked_in_count=len(checked),
                          can_start=scheduled and tournaments.clock() >= tournament['scheduled_at'] and len(checked) >= 4)
        if event:
            tournament.update(format_rules=asdict(event.rules), stage=event.stage, is_participant=account in event.players, readiness_deadline=event.deadline,
                              readiness_id=attempts.get(tournament['id']),
                              round=event.round,
                              can_enter_late=event.stage == 'qualification' and event.round == 1
                              and not event.queue.complete and account not in event.players,
                              awaiting_response=account in event.invited and account not in event.responded)
            if event.stage == 'qualification':
                cancelled = any(account in game.seats and game.id in event.queue.results and event.queue.results[game.id] is None
                                for game in event.queue.assignments.values())
                tournament['round_role'] = 'bye' if account in event.round_byes or cancelled else 'waiting'
        assigned = round_tables.get(tournament['id'], {})
        tournament['tables'] = [tables.table_preview(table)
                                for assignment_id, table in assigned.items()
                                if event and event.stage in ('qualification', 'knockout')
                                and assignment_id in event.queue.assignments and assignment_id not in event.queue.results] if tables else []
        if event and event.stage in ('qualification', 'knockout'):
            tournament['assignment'] = next((
                {'id': game.id, 'table_code': assigned[game.id].table_code,
                 'deadline': assignment_deadlines[tournament['id'], game.id],
                 'backup': getattr(assigned[game.id], 'tournament_backup_pending', False)
                 and account not in getattr(assigned[game.id], 'tournament_original_players', ())}
                for game in event.queue.assignments.values()
                if account in game.seats and game.id in assigned and game.id not in event.queue.results), None)
        if event and event.stage == 'draft':
            slot = event.next_pick(tournaments.clock())
            pending = next((key for key, player in event.draft_picks.items()
                            if player == account and key not in event.draft_confirmed), None)
            if pending is not None:
                tournament['draft_prompt'] = {'slot': pending, 'decision': 'ready',
                                               'deadline': event.draft_deadlines[pending], 'captain': event.seeds[pending - 1]}
            elif slot and event.seeds[slot - 1] == account:
                tournament['draft_prompt'] = {'slot': slot, 'decision': 'partner_choice',
                                               'deadline': event.draft_deadlines[slot],
                                               'candidates': event.draft_candidates()}
        if event and event.players:
            tournament['standings'] = event.standings()
        if event and event.teams:
            tournament['bracket'] = [
                {**row, 'table_code': table.table_code if table else None,
                 'live_score': getattr(table, 'tournament_live_score', None)}
                for row in event.bracket()
                for table in (assigned.get(row['assignment_id']),)
            ]
        if event and event.champions:
            tournament['champions'] = event.champions
        return tournament

    def checkpoint(tournament):
        save = getattr(tournaments.repository, 'save_state', None) if tournaments else None
        tid = tournament['id']
        if not save or tid not in competitions:
            return
        event = competitions[tid]
        context = {key: tournament[key] for key in ('id', 'group_id', 'scheduled_at', 'rules', 'format_rules', 'group_name', 'group_public_id') if key in tournament}
        references = []
        for assignment_id, table in tournament_tables.get(tid, {}).items():
            if event.stage not in ('qualification', 'knockout') or assignment_id not in event.queue.assignments or assignment_id in event.queue.results:
                continue
            references.append(dict(
                assignment_id=assignment_id, table_code=table.table_code, seats=list(table.tournament_seats),
                stage=table.tournament_stage,
                deadline=assignment_deadlines.get((tid, assignment_id)),
                started=bool(table.active_game_id),
                backup_attempted=getattr(table, 'tournament_backup_attempted', False),
                backup_pending=getattr(table, 'tournament_backup_pending', False),
                original_players=list(getattr(table, 'tournament_original_players', ())),
                closed=getattr(table, 'tournament_assignment_closed', False),
                full_since=getattr(table, 'tournament_full_since', None),
                readiness={table.members[member].account_id: deadline for member, deadline in table.start_readiness.items() if member in table.members},
            ))
        snapshot = dict(schema_version=1, stage=event.stage, active=event.stage != 'scheduled' or event.deadline is not None, context=context,
                        competition=encode(event), attempt=attempts.get(tid), tables=references)
        try:
            revisions[tid] = save(tid, revisions.get(tid, 0), snapshot)
        except Exception:
            # Never leave an uncommitted domain transition as the source of truth.
            if tid in durable_snapshots:
                competitions[tid] = decode(durable_snapshots[tid]['competition'])
            raise
        durable_snapshots[tid] = deepcopy(snapshot)

    def checkpoint_table(table):
        context = tournament_contexts.get(table.tournament_id)
        if context:
            checkpoint(context)
    sio.checkpoint_tournament_table = checkpoint_table

    async def restore(tid, saved):
        if tid in competitions:
            return
        snapshot = saved['snapshot']
        if snapshot.get('schema_version') != 1:
            raise ValueError('Unsupported tournament state version.')
        event = decode(snapshot['competition'])
        if event.stage == 'scheduled':
            event.deadline = None
        competitions[tid] = event
        revisions[tid] = saved['revision']
        durable_snapshots[tid] = deepcopy(snapshot)
        tournament = tournament_contexts[tid] = deepcopy(snapshot['context'])
        attempts[tid] = snapshot.get('attempt')
        # A completed game may have committed just before the state checkpoint.
        for game in reversed(history(tid)):
            assignment_id = game.get('assignment_id')
            if assignment_id not in event.queue.assignments or assignment_id in event.queue.results:
                continue
            winner = game['winning_team_index']
            result = Result(tuple(game['team_scores']), (0, 0), winner if winner in (0, 1) else None)
            if event.stage == 'qualification': event.record_qualification(assignment_id, result)
            elif event.stage == 'knockout': event.record_knockout(assignment_id, result)
        round_tables[tid] = {}
        tournament_tables[tid] = {}
        if tables:
            for reference in snapshot['tables']:
                key = reference['assignment_id']
                assignment = event.queue.assignments.get(key, Assignment(key, tuple(reference['seats'])))
                active = key in event.queue.assignments and key not in event.queue.results
                if not active:
                    continue
                effective = stage_settings(tournament, event, reference['stage'], assignment)
                table = tables.create_tournament_table(effective, assignment, table_code=reference['table_code'])
                table.tournament_stage = reference['stage']
                table.tournament_backup_attempted = reference['backup_attempted']
                table.tournament_backup_pending = reference['backup_pending']
                table.tournament_original_players = tuple(reference['original_players'])
                table.tournament_assignment_closed = reference['closed'] or not active
                table.tournament_full_since = None  # Connections and seats must be re-established.
                table.tournament_keep_seats = True
                tournament_tables[tid][key] = table
                if active:
                    round_tables[tid][key] = table
                    # Hands are not persisted. An interrupted game restarts, with a fresh entry window.
                    deadline = tournaments.clock() + 120_000 if reference['started'] else reference['deadline']
                    assignment_deadlines[tid, key] = deadline
                    track(expire_assignment(tournament, key, table, deadline))
        if event.stage == 'draft':
            track(run_draft(tournament, event))
        elif event.stage in ('qualification', 'knockout') and event.queue.complete:
            await advance(tournament, event)
        checkpoint(tournament)

    def track(coroutine):
        task = create_task(coroutine)
        timers.add(task)
        task.add_done_callback(timers.discard)

    async def recover_tournaments():
        load = getattr(tournaments.repository, 'recoverable_states', None) if tournaments else None
        if not load:
            return
        async with scheduling_lock:
            for saved in load():
                await restore(saved['tournament_id'], saved)

    sio.recover_tournaments = recover_tournaments

    async def ensure_restored(tid):
        if tid in competitions:
            return
        load = getattr(tournaments.repository, 'load_state', None) if tournaments else None
        if load:
            async with scheduling_lock:
                if tid not in competitions:
                    saved = load(tid)
                    if saved:
                        await restore(tid, saved)

    def stage_settings(tournament, event, stage, assignment):
        settings = deepcopy(tournament)
        settings['rules'] = deepcopy(tournament['rules'])
        settings['rules']['max_hands'] = event.rules.qualification_hands if stage == 'qualification' else None
        if stage == 'knockout':
            match = event.match_assignments.get(assignment.id)
            final = len(event.teams) == 2 or match not in ((1, 4), (2, 3))
            settings['rules']['score_type'] = 'points'
            settings['rules']['target_score'] = event.rules.final_target if final else event.rules.semifinal_target
        return settings

    async def publish(tournament):
        tid = tournament['id']
        event = competitions.get(tid)
        needed = (set(event.queue.assignments) - set(event.queue.results)
                  if event and event.stage in ('qualification', 'knockout') else set())
        retiring = [(assignment_id, table) for assignment_id, table in tournament_tables.get(tid, {}).items()
                    if assignment_id not in needed]
        # Commit the transition before closing its previous tables.
        checkpoint(tournament)
        if tables:
            for assignment_id, table in retiring:
                tables.retire_tournament_table(table)
                table.tournament_close_at = tournaments.clock() + 60_000
                retired_tables.setdefault(tid, {})[table.table_code] = table
                track(close_retired_table(tournament, table))
                tournament_tables[tid].pop(assignment_id, None)
                round_tables.get(tid, {}).pop(assignment_id, None)
        assignments = {account: round_tables[tid][assignment.id].table_code
                       for assignment in event.queue.assignments.values()
                       if event.stage in ('qualification', 'knockout') and assignment.id not in event.queue.results
                       and assignment.id in round_tables.get(tid, {})
                       for account in assignment.seats} if event else {}
        path = f"/g/{tournament.get('group_public_id') or tournament['group_id']}/tournaments/{tid}"
        for code, table in tuple(retired_tables.get(tid, {}).items()):
            if not tables.table_exists(code) or tables.get_table(code) is not table:
                retired_tables[tid].pop(code, None)
                continue
            final = bool(event and len(event.matches) == 1)
            table.tournament_progress = dict(stage=event.stage, round=event.round,
                knockout_stage='final' if final else 'semifinal', closes_at=table.tournament_close_at,
                assignments=assignments, tournament_url=path)
            update = getattr(sio, 'publish_table_update', None)
            if update:
                await update(code)
        await sio.emit('tournament:updated', {
            'group_id': tournament['group_id'], 'tournament_id': tournament['id'],
        }, room=f"group-tables:{tournament['group_id']}")

    async def close_retired_table(tournament, table):
        deadline = table.tournament_close_at
        while tournaments.clock() < deadline:
            await sleep((deadline - tournaments.clock()) / 1000)
        tid = tournament['id']
        try:
            if (not tables.table_exists(table.table_code) or tables.get_table(table.table_code) is not table
                    or table.tournament_close_at != deadline):
                return
            close = getattr(sio, 'force_close_tournament_table', None)
            if close:
                await close(table, f"/g/{tournament.get('group_public_id') or tournament['group_id']}/tournaments/{tid}")
        finally:
            retired_tables.get(tid, {}).pop(table.table_code, None)

    def provision(tournament, games):
        if not tables:
            return
        tid = tournament['id']
        round_tables[tid] = {}
        for game in games:
            offer(tournament, game)

    def offer(tournament, game):
        tid = tournament['id']
        event = competitions[tid]
        table = tables.create_tournament_table(stage_settings(tournament, event, event.stage, game), game)
        table.tournament_stage = competitions[tid].stage
        if table.tournament_stage == 'knockout':
            match = competitions[tid].match_assignments[game.id]
            table.tournament_keep_seats = sum(competitions[tid].series[match]) > 0
        round_tables[tid][game.id] = table
        tournament_tables.setdefault(tid, {})[game.id] = table
        schedule_offer(tournament, game.id, table)

    def schedule_offer(tournament, assignment_id, table, *, backup=False):
        tid = tournament['id']
        deadline = tournaments.clock() + (60_000 if backup else 120_000)
        assignment_deadlines[tid, assignment_id] = deadline
        task = create_task(expire_assignment(tournament, assignment_id, table, deadline))
        timers.add(task)
        task.add_done_callback(timers.discard)

    async def table_joined(table, member_id):
        tid = table.tournament_id
        if not tid or tid not in competitions or table.active_game_id or getattr(table, 'tournament_assignment_closed', False):
            return
        if member_id not in [seat.member_id for seat in table.seats]:
            return
        now = time()
        table.get_start_readiness(now)
        table.start_readiness[member_id] = now + 60
        lineup = tuple(seat.member_id for seat in table.seats)
        if all(lineup):
            if getattr(table, 'tournament_full_since', None) is None:
                table.tournament_full_since = now
            if getattr(table, 'tournament_backup_pending', False):
                # Everyone gets a fresh confirmation window after the replacement arrives.
                table.start_readiness = {member: now + 60 for member in lineup}
                table.tournament_backup_pending = False
            if all(table.start_readiness.get(member, 0) > now for member in lineup):
                start = getattr(sio, 'start_tournament_table', None)
                if start:
                    start(member_id)
                    table.start_readiness.clear()
        update = getattr(sio, 'publish_table_update', None)
        if update:
            await update(table.table_code)
        await publish(tournament_contexts[tid])

    sio.tournament_table_joined = table_joined

    async def expire_assignment(tournament, assignment_id, table, deadline):
        tid = tournament['id']
        while True:
            await sleep(0.5)
            event = competitions[tid]
            if event.stage != 'qualification' or round_tables[tid].get(assignment_id) is not table:
                return
            if assignment_id in event.queue.results or getattr(table, 'tournament_game_started', False) or table.active_game_id:
                return
            seated = {table.members[seat.member_id].account_id: seat.member_id for seat in table.seats
                      if seat.member_id in table.members}
            now = time()
            if len(seated) == 4:
                # Entry expiry cannot penalize players waiting for an unfilled seat.
                ready = table.get_start_readiness(now)
                ready_accounts = {account for account, member in seated.items() if ready.get(member, 0) > now}
                if len(ready_accounts) == 4:
                    continue
                full_since = getattr(table, 'tournament_full_since', None)
                if full_since is None:
                    table.tournament_full_since = now
                    continue
                if now < full_since + 60:
                    continue
                present = ready_accounts
            else:
                table.tournament_full_since = None
                if tournaments.clock() < deadline:
                    continue
                present = set(seated)
            if not getattr(table, 'tournament_backup_attempted', False):
                table.tournament_backup_attempted = True
                candidates = sorted({account for target, account, seen in viewers.values()
                                     if target == tid and seen >= monotonic() - 25 and account in event.round_byes})
                original = event.queue.assignments[assignment_id]
                table.tournament_original_players = original.seats
                replacement = event.resolve_missing_assignment(assignment_id, present, candidates[:1])
                if replacement:
                    table.tournament_seats = replacement.seats
                    table.tournament_backup_pending = True
                    for index, seat in enumerate(table.seats):
                        if seat.member_id in table.members and table.members[seat.member_id].account_id not in replacement.seats:
                            table.unassign_seat(index)
                    table.tournament_full_since = None
                    update = getattr(sio, 'publish_table_update', None)
                    if update:
                        await update(table.table_code)
                    schedule_offer(tournament, assignment_id, table, backup=True)
                    await publish(tournament)
                    return
                # resolve_missing_assignment already records the cancelled game.
                event.byes.update(set(original.seats) - set(present))
            else:
                event.queue.results[assignment_id] = None
                event.byes.update(set(event.queue.assignments[assignment_id].seats) | set(getattr(table, 'tournament_original_players', ())))
            table.tournament_assignment_closed = True
            table.start_readiness.clear()
            update = getattr(sio, 'publish_table_update', None)
            if update:
                await update(table.table_code)
            await advance(tournament, event)
            return

    async def advance(tournament, event):
        if event.queue.complete:
            if event.stage == 'knockout':
                provision(tournament, event.assign_knockouts())
            elif event.stage == 'qualification':
                if event.round == event.rules.qualification_rounds:
                    event.open_draft(Random())
                    round_tables[tournament['id']] = {}
                    if event.stage == 'draft':
                        event.next_pick(tournaments.clock())
                        task = create_task(run_draft(tournament, event))
                        timers.add(task)
                        task.add_done_callback(timers.discard)
                else:
                    provision(tournament, event.assign_round(event.players, Random()))
        await publish(tournament)

    async def run_draft(tournament, event):
        while event.stage == 'draft':
            now = tournaments.clock()
            changed = False
            for slot, deadline in tuple(event.draft_deadlines.items()):
                if deadline <= now and slot in event.draft_picks:
                    event.answer_partner(slot, False, now)
                    changed = True
            slot = event.next_pick(now)
            if slot and not event.draft_candidates():
                event.stage = 'completed'
                changed = True
            elif slot and event.draft_deadlines[slot] <= now:
                event.pick_partner(slot, Random().choice(event.draft_candidates()), now)
                changed = True
            if changed:
                await publish(tournament)
            await sleep(0.5)

    @sio.on('tournament:late_join')
    async def late_join(sid, data=None):
        response = await request(data, lambda account, p: {
            'account': account, 'tournament': tournaments.details(account, p.get('tournament_id'))})
        if 'error' in response:
            return response
        tournament = response['tournament']
        event = competitions.get(tournament['id'])
        try:
            if not event:
                raise ValueError('Late entry is closed.')
            event.late_join(response['account'])
        except ValueError as error:
            return error_response(error)
        await publish(tournament)
        return {'tournament': view(tournament, response['account'])}

    @sio.on('tournament:draft')
    async def draft(sid, data=None):
        response = await request(data, lambda account, p: {
            'account': account, 'tournament': tournaments.details(account, p.get('tournament_id'))})
        if 'error' in response:
            return response
        account, tournament = response['account'], response['tournament']
        event = competitions.get(tournament['id'])
        payload = data or {}
        slot = payload.get('slot')
        now = tournaments.clock()
        try:
            if not event or event.stage != 'draft' or type(slot) is not int or now >= event.draft_deadlines.get(slot, 0):
                raise ValueError('The draft offer has expired.')
            if slot in event.draft_picks:
                if event.draft_picks[slot] != account:
                    raise PermissionError('This offer is for another player.')
                event.answer_partner(slot, payload.get('accepted') is True, now)
                if len(event.draft_confirmed) == event.captain_count:
                    event.lock_pairs({key: (event.seeds[key - 1], player) for key, player in event.draft_picks.items()})
                    provision(tournament_contexts[tournament['id']], event.assign_knockouts())
            else:
                if event.seeds[slot - 1] != account:
                    raise PermissionError('Only the captain may choose.')
                player = payload.get('player')
                if player == '__random__' and event.draft_candidates():
                    player = Random().choice(event.draft_candidates())
                event.pick_partner(slot, player, now)
        except (ValueError, PermissionError) as error:
            return error_response(error)
        await publish(tournament)
        return {'tournament': view(tournament, account)}

    def history(tournament_id):
        load = getattr(tournaments.repository, 'game_history', None)
        return load(tournament_id) if load else []

    def history_entry(game):
        winner = game['winning_team_index']
        scores = game['team_scores']
        winning_side = winner if winner in (0, 1) else 0
        sides = [[p for p in game['participant_snapshots'] if p['team_index'] == side]
                 for side in range(2)]
        stage = game['stage']
        if stage == 'knockout':
            matchup = game['matchup']
            stage = 'semifinal' if matchup in ('1-4', '2-3', 'semifinal-1', 'semifinal-2') else 'final'
        return dict(id=game['id'], date=game['completed_at'], stage=stage,
                    qualification_round=game['qualification_round'], winners=sides[winning_side],
                    others=sides[1 - winning_side],
                    draw=winner not in (0, 1),
                    score='–'.join(str(scores[side]) for side in (winning_side, 1 - winning_side)))

    async def completed(table, points, hands, winner, rounds_played):
        tid = table.tournament_id
        event = competitions.get(tid)
        if not event or event.stage not in ('qualification', 'knockout'):
            return
        assignment_id = next((key for key, value in round_tables.get(tid, {}).items()
                              if value is table), None)
        if assignment_id is None:
            return
        if assignment_id in event.queue.results:
            return
        stage = event.stage
        assignment = event.queue.assignments[assignment_id]
        match = event.match_assignments.get(assignment_id)
        save = getattr(tournaments.repository, 'save_game', None)
        if save:
            event = deepcopy(event)
        result = Result(points, hands, winner)
        if event.stage == 'knockout':
            if assignment_id in event.match_assignments and all(seat.member_id in table.members for seat in table.seats):
                match = event.match_assignments[assignment_id]
                players = tuple(table.members[seat.member_id].account_id for seat in table.seats)
                for seed, pair in zip(match, (players[::2], players[1::2])):
                    if set(pair) == set(event.teams[seed]):
                        event.teams[seed] = pair
            event.record_knockout(assignment_id, result)
        else:
            event.record_qualification(assignment_id, result)
        if save:
            players = getattr(table, 'tournament_game_players', None)
            if players is None:
                names = {member.account_id: member.name for member in table.members.values()}
                players = [(account, names.get(account)) for account in assignment.seats]
            participants = [
                dict(account_id=account, display_name=name, seat_index=index,
                     team_index=index % 2, is_guest=False, username=None)
                for index, (account, name) in enumerate(players)
            ]
            summary = dict(
                stage='completed' if event.champions else 'interrupted',
                standings=event.standings(),
                bracket=[dict(row, table_code=None) for row in event.bracket()] if event.teams else [],
                champions=event.champions or [],
            )
            save(tid, assignment_id, stage, event.round if match is None else None,
                 '-'.join(map(str, match)) if match else None, table.active_game_id,
                 table.table_code, tournaments.clock(), points, winner, rounds_played, participants, summary)
            competitions[tid] = event
        await advance(tournament_contexts[tid], event)

    async def update_live_score(table, points):
        tournament = tournament_contexts.get(table.tournament_id)
        if tournament is None or getattr(table, 'tournament_live_score', None) == points:
            return
        table.tournament_live_score = points
        await publish(tournament)

    sio.tournament_live_score = update_live_score
    sio.tournament_game_completed = completed
    tournament_contexts = {}

    @sio.on('tournament:leave_view')
    async def leave_view(sid, data=None):
        if viewers.get(sid, (None,))[0] == (data or {}).get('tournament_id'):
            viewers.pop(sid, None)

    @sio.on('tournament:delete')
    async def delete(sid, data=None):
        def remove(account, payload):
            tournament = tournaments.get(account, payload.get('tournament_id'))
            event = competitions.get(tournament.id)
            if event and (event.stage != 'scheduled' or event.deadline is not None):
                raise ValueError('Cannot delete a tournament after readiness opens.')
            tournaments.delete(account, tournament.id)
            return {'group_id': tournament.group_id, 'id': tournament.id}

        async with scheduling_lock:
            response = await request(data, remove)
            if 'error' in response:
                return response
            tid = response['id']
            competitions.pop(tid, None)
            attempts.pop(tid, None)
            tournament_contexts.pop(tid, None)
            for session, (target, _, _) in tuple(viewers.items()):
                if target == tid:
                    viewers.pop(session, None)
        await publish(response)
        return {'deleted': True}

    @sio.on('tournament:start')
    async def start(sid, data=None):
        async with scheduling_lock:
            return await start_tournament(data)

    async def start_tournament(data):
        def authorize(account, payload):
            tournament = tournaments.details(account, payload.get('tournament_id'))
            load_state = getattr(tournaments.repository, 'load_state', None)
            if load_state and load_state(tournament['id']) and tournament['id'] not in competitions:
                raise ValueError('Tournament recovery is required before starting.')
            if stored_summary(tournament['id']) is not None:
                raise ValueError('This tournament already has recorded games.')
            group = tournaments.groups.get_group(account, tournament['group_id'])
            if group.membership_for(account).role.value not in ('owner', 'admin'):
                raise PermissionError('Only group admins may start tournaments.')
            tournament.update(group_name=group.name, group_public_id=group.public_id)
            return {'tournament': tournament, 'account': account,
                    'members': {member.account_id for member in group.memberships if member.left_at is None}}
        response = await request(data, authorize)
        if 'error' in response:
            return response
        tournament = response['tournament']
        tid = tournament['id']
        event = competitions.setdefault(tid, Competition(tournament['scheduled_at'], rules=TournamentRules(**tournament.get('format_rules', {}))))
        try:
            event.start(tournaments.clock())
            games = event.assign_round(event.players, Random())
        except ValueError as error:
            return error_response(error)
        tournament_contexts[tid] = tournament
        provision(tournament, games)
        await publish(tournament)
        return {'tournament': view(tournament, response['account'])}

    @sio.on('tournament:check_in')
    async def check_in(sid, data=None):
        def authorize(account, payload):
            tournament = tournaments.details(account, payload.get('tournament_id'))
            group = tournaments.groups.get_group(account, tournament['group_id'])
            tournament.update(group_name=group.name, group_public_id=group.public_id)
            return {'tournament': tournament, 'account': account}
        response = await request(data, authorize)
        if 'error' in response:
            return response
        tournament = response['tournament']
        tid = tournament['id']
        await ensure_restored(tid)
        async with scheduling_lock:
            event = competitions.setdefault(tid, Competition(tournament['scheduled_at'], rules=TournamentRules(**tournament.get('format_rules', {}))))
            try:
                event.check_in(response['account'], tournaments.clock(), accepted=(data or {}).get('accepted', True))
            except ValueError as error:
                return error_response(error)
            tournament_contexts[tid] = tournament
            await publish(tournament)
            return {'tournament': view(tournament, response['account'])}

    # Preserve the old event name while clients update; it no longer opens a timed offer.
    @sio.on('tournament:ready')
    async def ready(sid, data=None):
        return await check_in(sid, data)

    @sio.on('tournament:create')
    async def create(sid, data=None):
        return await request(data, lambda account, p: {'tournament': asdict(tournaments.create(
            account, p.get('group_id'), p.get('scheduled_at'), p.get('rules')))})

    @sio.on('tournament:list')
    async def list_tournaments(sid, data=None):
        def load(account, payload):
            items = tournaments.list_details(account, payload.get('group_id'))
            for item in items:
                event = competitions.get(item['id'])
                state = getattr(tournaments.repository, 'load_state', lambda tid: None)(item['id']) if event is None else None
                saved = stored_summary(item['id']) if event is None else None
                if state:
                    restored = decode(state['snapshot']['competition'])
                    item.update(stage=restored.stage, champions=restored.champions or [])
                elif event:
                    item.update(stage=event.stage)
                champions = event.champions if event else (saved or {}).get('champions')
                if champions:
                    item.update(stage='completed', champions=champions)
            return {'tournaments': items}

        return await request(data, load)

    @sio.on('tournament:get')
    async def get(sid, data=None):
        def load(account, payload):
            tournament = tournaments.details(account, payload.get('tournament_id'))
            if tournament['id'] not in competitions:
                summary = stored_summary(tournament['id'])
                if summary is not None:
                    tournament.update(summary, stage=summary.get('stage', 'interrupted'))
                    standings = summary.get('standings', [])
                    if any('point_differential_per_game' not in player for player in standings):
                        differential, played = Counter(), Counter()
                        for game in history(tournament['id']):
                            if game['stage'] != 'qualification':
                                continue
                            for participant in game['participant_snapshots']:
                                player = participant.get('account_id')
                                if player is not None:
                                    played[player] += 1
                                    side = participant['team_index']
                                    scores = game['team_scores']
                                    differential[player] += scores[side] - scores[1 - side]
                        tournament['standings'] = [
                            dict(player, point_differential_per_game=differential[player['account_id']] / played[player['account_id']]
                                 if played[player['account_id']] else None)
                            for player in standings
                        ]
            return {'tournament': tournament, 'account': account}

        response = await request(data, load)
        if 'error' in response:
            return response
        tournament, account = response['tournament'], response['account']
        await ensure_restored(tournament['id'])
        viewers[sid] = (tournament['id'], account, monotonic())
        return {'tournament': view(tournament, account)}

    @sio.on('tournament:history')
    async def tournament_history(sid, data=None):
        def load(account, payload):
            tournament = tournaments.get(account, payload.get('tournament_id'))
            page = payload.get('page', 1)
            if type(page) is not int or page < 1:
                raise ValueError('Invalid history page.')
            games = history(tournament.id)
            page_size = 10
            total_pages = max(1, (len(games) + page_size - 1) // page_size)
            page = min(page, total_pages)
            offset = (page - 1) * page_size
            return {'history': dict(entries=[history_entry(game) for game in games[offset:offset + page_size]],
                                    page=page, total_pages=total_pages, total_games=len(games))}
        return await request(data, load)

    @sio.on('tournament:set_attendance_intent')
    async def set_attendance_intent(sid, data=None):
        response = await request(data, lambda account, p: {'tournament': tournaments.set_attendance_intent(
            account, p.get('tournament_id'), p.get('response', p.get('attending')))})
        if 'tournament' in response:
            tournament = response['tournament']
            await sio.emit('tournament:updated', {
                'group_id': tournament['group_id'], 'tournament_id': tournament['id'],
            }, room=f"group-tables:{tournament['group_id']}")
        return response
