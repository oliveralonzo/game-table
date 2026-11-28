import asyncio
from itertools import count
from types import SimpleNamespace
from socketio import AsyncServer

from game_table.api.ws.session_registry import SessionRegistry
from game_table.api.ws.table_ws import register_table_events
from game_table.application.group_table_service import GroupTableService
from game_table.application.table_registry import TableRegistry
from game_table.application.table_service import TableService
from game_table.application.table_service_router import TableServiceRouter
from game_table.tournament.competition import Assignment


def test_closing_a_retired_table_only_removes_players_still_there():
    async def exercise():
        groups = SimpleNamespace(is_member=lambda account, group: True)
        codes = count(1)
        registry = TableRegistry(SimpleNamespace(allocate=lambda code: '1234'))
        group_tables = GroupTableService(groups, registry, code_factory=lambda: f'{next(codes):06d}')
        router = TableServiceRouter(TableService(registry=registry), group_tables, registry)
        sessions = SessionRegistry()
        sio = AsyncServer(async_mode='asgi')
        events, left = [], []
        async def emit(name, data=None, **kwargs): events.append((name, data, kwargs))
        async def leave_room(sid, code): left.append((sid, code))
        sio.emit, sio.leave_room = emit, leave_room
        register_table_events(sio, router, None, sessions, None)
        tournament = {'id': 't', 'group_id': 'g', 'rules': {}}
        old = group_tables.create_tournament_table(tournament, Assignment('q1:0', tuple('abcd')))
        for account in 'ab':
            sessions.bind_connection('sid-' + account, 'client-' + account)
            member = sessions.get_or_create_member_id('sid-' + account)
            router.join_table(member, old.table_code, account, account_id=account)
        group_tables.retire_tournament_table(old)
        next_table = group_tables.create_tournament_table(tournament, Assignment('q2:0', tuple('abcd')))
        old_a = sessions.resolve_member_id('sid-a')
        router.leave_table(old_a)
        sessions.remove_member_sessions(old_a)
        next_a = sessions.get_or_create_member_id('sid-a')
        router.join_table(next_a, next_table.table_code, 'a', account_id='a')
        await sio.force_close_tournament_table(old, '/g/group/tournaments/t')
        assert not router.table_exists(old.table_code)
        assert router.get_table_code_for_member(next_a) == next_table.table_code
        assert sessions.resolve_member_id('sid-a') == next_a
        assert sessions.get_member_id('sid-b') is None
        removed = [event for event in events if event[0] == 'table:removed']
        assert removed == [('table:removed', {'table_code': old.table_code, 'return_url': '/g/group/tournaments/t'}, {'to': 'sid-b'})]
        assert left == [('sid-b', old.table_code)]
    asyncio.run(exercise())
