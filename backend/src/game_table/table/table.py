from game_table.table.player_badge import valid_badge, MAX_DISPLAY_NAME_LENGTH
"""
Table class
Author: Oliver Alonzo
Supported by ChatGPT (GPT-5)
Date: 2026-02-15
Version: 0.1

Manages table lifecycle, membership, seating, host control,
and the attachment/detachment of a single Game instance.

Responsibilities:
- Maintain members (host + viewers + players).
- Enforce seat constraints (min 2, max 4).
- Control host transfer and table closure.
- Attach, block, resume, and detach a Game by ID.
- Halt game automatically if a required seat becomes empty.

Design:
- Aggregate root.
- All mutations occur through Table methods.
- Members and Seats are governed entities.
- Application services authorize seat changes and game starts.
- Game is attached but not owned conceptually.
"""


from uuid import uuid4
from game_table.table.player_queue import PlayerQueue
from game_table.table.post_game_transition import PostGameTransition
from secrets import choice
from enum import Enum
from typing import Dict, Generic, List, Optional, Set, TypeVar


RulesT = TypeVar("RulesT")


# ----------------------------- Enumerations ----------------------------- #

class TableState(str, Enum):
    OPEN = "open"
    IN_GAME = "in_game"
    GAME_BLOCKED = "game_blocked"


# ------------------------------- Skeleton ------------------------------- #

class Table(Generic[RulesT]):
    """
    Aggregate root for table domain.

    Invariants:
    - Private tables have one host; group tables have no host.
    - Seat count between 2 and 4.
    - At most one active Game attached.
    - Game cannot exist without fully populated seats at start.
    """

    MIN_SEATS = 2
    MAX_SEATS = 4

    def __init__(
        self,
        table_code: str,
        host_member_id: str | None,
        host_name: str | None = None,
        host_account_id: str | None = None,
        host_account_username: str | None = None,
        rules: RulesT | None = None,
        *,
        group_id: str | None = None,
        start_empty: bool = False,
    ):
        """
        Create a new Table aggregate.

        Invariants enforced at construction:
        - Tables can be created empty; private tables acquire a host on entry.
        - Host must have a non-empty display name.
        """

        if group_id is not None and (not group_id.strip() or host_member_id is not None):
            raise ValueError("Group tables require a group and are created without a host.")
        if group_id is None and not start_empty and not host_member_id:
            raise ValueError("Host member_id is required.")

        resolved_host_name = host_name or host_member_id

        if group_id is None and not start_empty and (not resolved_host_name or not resolved_host_name.strip()):
            raise ValueError("Host name is required.")

        if start_empty and host_member_id is not None:
            raise ValueError("Empty tables cannot have an initial host.")

        self._group_id = group_id
        self.tournament_id = None
        self.tournament_seats = ()
        self.tournament_stage = None
        self.instance_id = str(uuid4())
        self.invite_token: str | None = None
        self.group_name: str | None = None
        self.table_code: str = table_code

        self.unseat_confirmations = {}
        self.unseat_cooldowns = {}
        self.finished_game_close = None
        self.end_game_confirmation = None
        self._player_queue = PlayerQueue()
        self.start_game_confirmation = None
        self.start_readiness = {}
        self.readiness_lineup = ()
        self.start_game_requester = None
        self._post_game_transition: PostGameTransition | None = None
        self._post_game_transition_id: str | None = None
        self._post_game_seats_applied = False
        self._post_game_ready_lineup = None
        self._post_game_clock = None
        self._state: TableState = TableState.OPEN

        self._members: Dict[str, "Member"] = {}
        self._seats: List["Seat"] = []

        self._host_id: Optional[str] = None
        self._reserved_host_identity: str | None = None
        self._reserved_host_details: dict | None = None
        self._active_game_id: Optional[str] = None
        self._pending_rules = rules
        self._game_changed_seats: Set[int] = set()
        self._game_seat_locks: Dict[str, int] = {}
        self._random_seats: Dict[str, int] = {}
        self._seating_sequence = 0
        self._previous_seating_sequences: Dict[str, int] = {}
        self._previous_seats: Dict[str, int] = {}
        self._previous_seat_methods: Dict[str, str] = {}
        self._seat_locks_active = False
        self._member_session_identities: Dict[str, str] = {}

        self._hand_view_permissions: Dict[str, Set[str]] = {}
        self._hand_visibility_enabled: Set[str] = set()

        self._is_persistent: bool = False

        self._initialize_default_seats()
        if group_id is None and not start_empty:
            self._add_initial_host(
                host_member_id, resolved_host_name, host_account_id, host_account_username,
            )


    # ------------------------- Internal Setup -------------------------- #

    def _initialize_default_seats(self) -> None:
        """
        Initialize table with maximum number of seats.

        Default design:
        - Table starts at MAX_SEATS.
        - Host may reduce later (within bounds).
        """
        self._seats = [Seat(index=i) for i in range(self.MAX_SEATS)]


    def _add_initial_host(
        self,
        member_id: str,
        name: str,
        account_id: str | None = None,
        account_username: str | None = None,
    ) -> None:
        """
        Create and register the initial host member.

        Invariant:
        - Table must always have exactly one host while not CLOSED.
        - Host must have a non-empty display name.
        """

        if member_id in self._members:
            raise ValueError("Host already exists in members.")

        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Host name is required.")
        if len(clean_name) > MAX_DISPLAY_NAME_LENGTH:
            raise ValueError("Display name cannot exceed 24 characters.")

        host = Member(
            member_id=member_id,
            name=clean_name,
            account_id=account_id,
            account_username=account_username,
        )
        self._members[member_id] = host
        self._host_id = member_id


    # ---------------------------- Properties --------------------------- #

    @property
    def group_id(self) -> str | None:
        return self._group_id

    @property
    def state(self) -> TableState:
        return self._state

    @property
    def seat_count(self) -> int:
        return len(self._seats)

    @property
    def members(self) -> Dict[str, "Member"]:
        return self._members.copy()

    @property
    def seats(self) -> List["Seat"]:
        return list(self._seats)

    @property
    def host_id(self) -> str | None:
        return self._host_id

    @property
    def active_game_id(self) -> Optional[str]:
        return self._active_game_id


    @property
    def pending_rules(self) -> RulesT | None:
        return self._pending_rules

    @property
    def is_persistent(self) -> bool:
        """
        Whether this table is marked to survive idle cleanup.
        """
        return self._is_persistent



    # -------------------------- Member Control ------------------------- #

    ## NEEDS TO CHECK FOR DUPLICATE NAMES
    ## ALSO MISSING: A METHOD TO UPDATE NAME

    def add_member(
        self,
        member_id: str,
        name: str,
        account_id: str | None = None,
        account_username: str | None = None,
    ) -> None:
        """
        Add a new member to the table.

        Rules:
        - Member ID must be unique.
        - Display name must be non-empty.
        - Display name must be unique within the table (case-insensitive).
        - Adding a member does not assign a seat.
        """
        if member_id in self._members:
            raise ValueError("Member already exists.")

        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Name is required.")
        if len(clean_name) > MAX_DISPLAY_NAME_LENGTH:
            raise ValueError("Display name cannot exceed 24 characters.")

        for m in self._members.values():
            if m.name.lower() == clean_name.lower():
                raise ValueError("Name already taken.")

        self._members[member_id] = Member(
            member_id=member_id,
            name=clean_name,
            account_id=account_id,
            account_username=account_username,
        )

        if self.group_id is None and self._host_id is None and self._reserved_host_identity is None:
            self._host_id = member_id

    def bind_seat_identity(self, member_id: str, identity: str | None) -> None:
        self._ensure_member_exists(member_id)
        if identity:
            old_identity = self._seat_identity(member_id)
            self._member_session_identities[member_id] = identity
            new_identity = self._seat_identity(member_id)
            if old_identity in self._previous_seating_sequences:
                self._previous_seating_sequences.setdefault(new_identity, self._previous_seating_sequences[old_identity])
            if old_identity in self._random_seats:
                self._random_seats.setdefault(new_identity, self._random_seats[old_identity])
            if old_identity in self._previous_seats:
                self._previous_seats.setdefault(new_identity, self._previous_seats[old_identity])
                self._previous_seat_methods.setdefault(new_identity, self._previous_seat_methods.get(old_identity, "manual"))

    def _seat_identity(self, member_id: str) -> str:
        account_id = self._members[member_id].account_id
        return (f"account:{account_id}" if account_id else
                self._member_session_identities.get(member_id, f"member:{member_id}"))

    def get_member_identity(self, member_id: str) -> str:
        """Stable account/session identity, including across seat reclamation."""
        self._ensure_member_exists(member_id)
        return self._seat_identity(member_id)

    def get_game_seat_locks(self) -> Dict[str, int]:
        return {member_id: self._game_seat_locks[self._seat_identity(member_id)]
                for member_id in self._members
                if self._seat_identity(member_id) in self._game_seat_locks}

    def get_seating_orders(self) -> list[int | None]:
        occupied = sorted((seat for seat in self._seats if seat.member_id is not None),
                          key=lambda seat: seat.seating_sequence)
        orders = {seat.index: order for order, seat in enumerate(occupied, 1)}
        return [(seat.forced_seating_order or orders.get(seat.index))
                if seat.member_id is not None else None for seat in self._seats]

    def get_previous_seats(self) -> Dict[str, int]:
        return {member_id: self._previous_seats[self._seat_identity(member_id)]
                for member_id in self._members
                if self._seat_identity(member_id) in self._previous_seats}

    @property
    def has_seating_history(self) -> bool:
        return bool(self._previous_seats)

    def reset_seating(self) -> None:
        self._ensure_post_game_seating_open()
        self._ensure_no_game_exists("End the game before resetting seating.")
        for index in range(self.seat_count):
            self.unassign_seat(index)
        self._previous_seating_sequences.clear()
        self._random_seats.clear()
        self._previous_seats.clear()
        self._previous_seat_methods.clear()

    def clear_game_seat_locks(self) -> None:
        self._seat_locks_active = False
        self._game_seat_locks.clear()

    def reserve_host(self, creator_identity: str, host_name: str | None = None, host_username: str | None = None) -> None:
        if self.group_id is not None or self._members or not creator_identity:
            raise ValueError("Host reservation requires an empty private table and creator identity.")
        self._reserved_host_identity = creator_identity
        self._reserved_host_details = {"name": host_name, "account_username": host_username}

    def claim_reserved_host(self, member_id: str, creator_identity: str | None) -> None:
        if self._reserved_host_identity and creator_identity == self._reserved_host_identity:
            if member_id not in self._members:
                raise ValueError("Host must be a participant.")
            self._host_id = member_id
            self._reserved_host_identity = None
            self._reserved_host_details = None

    def get_host_details(self) -> dict:
        host = self._members.get(self._host_id)
        if host:
            return {"name": host.name, "account_username": host.account_username}
        return self._reserved_host_details or {"name": None, "account_username": None}

    def find_member_id_by_account_id(self, account_id: str | None) -> str | None:
        if not account_id:
            return None

        for member_id, member in self._members.items():
            if member.account_id == account_id:
                return member_id

        return None

    def replace_member_id(
        self,
        old_member_id: str,
        new_member_id: str,
        account_id: str,
        account_username: str | None = None,
    ) -> None:
        self._ensure_member_exists(old_member_id)

        if new_member_id in self._members:
            raise ValueError("Member already exists.")

        old_member = self._members[old_member_id]
        if old_member.account_id != account_id:
            raise ValueError("Member does not represent account.")
        if old_member_id in self.start_readiness:
            self.start_readiness[new_member_id] = self.start_readiness.pop(old_member_id)
        self.readiness_lineup = tuple(new_member_id if member == old_member_id else member
                                      for member in self.readiness_lineup)
        if old_member_id in self.unseat_confirmations:
            self.unseat_confirmations[new_member_id] = self.unseat_confirmations.pop(old_member_id)
        if old_member_id in self.unseat_cooldowns:
            self.unseat_cooldowns[new_member_id] = self.unseat_cooldowns.pop(old_member_id)
        if self.end_game_confirmation is not None:
            self.end_game_confirmation.replace_player(old_member_id, new_member_id)
        if self.start_game_confirmation is not None:
            self.start_game_confirmation.replace_player(old_member_id, new_member_id)
        if self.start_game_requester == old_member_id:
            self.start_game_requester = new_member_id
        self._player_queue.replace(old_member_id, new_member_id)
        if self._post_game_transition is not None:
            self._post_game_transition.replace_player(old_member_id, new_member_id)

        self._members[new_member_id] = Member(
            member_id=new_member_id,
            name=old_member.name,
            account_id=account_id,
            account_username=account_username or old_member.account_username,
        )
        self._members[new_member_id].badge_label = old_member.badge_label
        del self._members[old_member_id]
        self._member_session_identities.pop(old_member_id, None)

        if self._host_id == old_member_id:
            self._host_id = new_member_id

        for seat in self._seats:
            if seat.member_id == old_member_id:
                self._post_game_ready_lineup = None
                seat.member_id = new_member_id

        if old_member_id in self._hand_view_permissions:
            self._hand_view_permissions[new_member_id] = (
                self._hand_view_permissions.pop(old_member_id)
            )

        for viewers in self._hand_view_permissions.values():
            if old_member_id in viewers:
                viewers.discard(old_member_id)
                viewers.add(new_member_id)

        if old_member_id in self._hand_visibility_enabled:
            self._hand_visibility_enabled.discard(old_member_id)
            self._hand_visibility_enabled.add(new_member_id)

    def update_name(self, member_id: str, name: str) -> None:
        """
        Update a member's display name.

        Rules:
        - Member must exist.
        - Display name must be non-empty.
        - Display name must be unique within the table, case-insensitive.
        """

        self._ensure_member_exists(member_id)

        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Name is required.")
        if len(clean_name) > MAX_DISPLAY_NAME_LENGTH:
            raise ValueError("Display name cannot exceed 24 characters.")

        for other_member_id, member in self._members.items():
            if other_member_id == member_id:
                continue

            if member.name.lower() == clean_name.lower():
                raise ValueError("Name already taken.")

        self._members[member_id].name = clean_name
        self._members[member_id].badge_label = valid_badge(clean_name, self._members[member_id].badge_label)


    def remove_member(self, member_id: str) -> None:
        """
        Remove a member from the table.

        Rules:
        - Member must exist.
        - If the removed member is host and other members remain,
        host is automatically transferred to another member.
        - If member occupies a seat, it becomes empty.
        - If a game is active and a seated member leaves,
        the game is automatically blocked.
        - Hand view permissions referencing this member are cleaned up.
        """

        self._ensure_member_exists(member_id)
        self.unseat_confirmations.pop(member_id, None)
        self.unseat_cooldowns.pop(member_id, None)

        if self._post_game_transition is not None:
            self._post_game_transition.withdraw(member_id)
        self._player_queue.leave(member_id)
        was_host = member_id == self._host_id

        # If seated, unassign seat
        seat_index = self._find_seat_by_member(member_id)
        if seat_index is not None:
            if self._active_game_id is not None:
                self._game_changed_seats.add(seat_index)
            self._post_game_ready_lineup = None
            self._seats[seat_index].member_id = None
            self._seats[seat_index].selection_method = None

            # If game running, block it
            if self._state == TableState.IN_GAME:
                self._state = TableState.GAME_BLOCKED

            # Remove player-specific permission key
            if member_id in self._hand_view_permissions:
                del self._hand_view_permissions[member_id]

        self._remove_member_from_hand_view_permissions(member_id)

        self._hand_visibility_enabled.discard(member_id)

        # Remove from members
        del self._members[member_id]
        self._member_session_identities.pop(member_id, None)

        # Host transfer logic (domain-level responsibility)
        if was_host and self._members:
            # Deterministic transfer: first remaining member
            self._host_id = next(iter(self._members.keys()))
        self._refresh_post_game_after_departure()


    def transfer_host(self, acting_member_id: str, new_host_id: str) -> None:
        """
        Transfer host role.

        Rules:
        - Only current host may transfer.
        - New host must exist.
        - Cannot transfer to self.
        """

        self._ensure_host(acting_member_id, "Only host may transfer host role.")

        if new_host_id not in self._members:
            raise ValueError("New host must be an existing member.")

        if new_host_id == self._host_id:
            raise ValueError("Member is already host.")

        self._host_id = new_host_id


    # --------------------------- Seat Control -------------------------- #

    def add_seat(self) -> None:
        """
        Add one seat to the table.

        Rules:
        - Table must be OPEN.
        - Cannot exceed MAX_SEATS.
        """
        self._ensure_post_game_seating_open()


        self._ensure_state(TableState.OPEN, "Seats can only be modified while table is open.")

        if self.seat_count >= self.MAX_SEATS:
            raise ValueError("Maximum seat count reached.")

        new_index = len(self._seats)
        self._post_game_ready_lineup = None
        self._seats.append(Seat(index=new_index))


    def remove_seat(self) -> None:
        """
        Remove the last seat.

        Rules:
        - Seat count may not go below MIN_SEATS.
        - Cannot modify seats while a game exists.
        - If seat is occupied, member is automatically unassigned.
        """
        self._ensure_post_game_seating_open()


        self._ensure_no_game_exists("Cannot modify seats while a game exists.")

        if self.seat_count <= self.MIN_SEATS:
            raise ValueError("Cannot go below minimum seat count.")

        last_seat = self._seats[-1]

        # Automatically unassign if occupied
        last_seat.member_id = None

        self._post_game_ready_lineup = None
        self._seats.pop()


    def tournament_seat_options(self, member_id: str) -> tuple[int, ...] | None:
        if not self.tournament_id:
            return None
        if getattr(self, 'tournament_assignment_closed', False):
            return ()
        account = self._members[member_id].account_id
        if account not in self.tournament_seats:
            return ()
        index = self.tournament_seats.index(account)
        if self.tournament_stage == 'knockout' and not getattr(self, 'tournament_keep_seats', False):
            return (index, (index + 2) % 4)
        return (index,)

    def assign_seat(self, member_id: str, seat_index: int, selection_method: str = "manual") -> int:
        """
        Assign a member to a seat.

        Rules:
        - Member must exist.
        - Seat index must be valid.
        - Seat must be empty.
        - Member may occupy at most one seat.
        - If a blocked game becomes fully seated again,
        it may resume.
        """
        self._ensure_post_game_seating_open()

        if selection_method not in ("manual", "random"):
            raise ValueError("Invalid seat selection method.")
        if member_id not in self._members:
            raise ValueError("Member does not exist.")

        identity = self._seat_identity(member_id)
        random_requested = selection_method == "random"
        random_seat = self._random_seats.get(identity)
        game_seat = self._game_seat_locks.get(identity) if self._seat_locks_active else None
        if game_seat is not None:
            if selection_method == "manual" and seat_index != game_seat:
                raise ValueError("You can only reclaim your original seat until this game ends.")
            seat_index = game_seat
            selection_method = self._previous_seat_methods.get(identity, selection_method)
        allowed = self.tournament_seat_options(member_id)
        if game_seat is None and random_requested:
            available = [seat.index for seat in self._seats
                         if seat.member_id is None and (allowed is None or seat.index in allowed)]
            if not available:
                raise ValueError("No available seats.")
            seat_index = random_seat if random_seat in available else choice(available)

        if allowed is not None and seat_index not in allowed:
            raise PermissionError("That seat is not assigned to you.")
        self._ensure_seat_index_valid(seat_index)

        seat = self._seats[seat_index]

        if seat.member_id is not None:
            raise ValueError("Seat already occupied.")

        # Ensure member is not already seated elsewhere
        existing = self._find_seat_by_member(member_id)
        if existing is not None:
            raise ValueError("Member already occupies a seat.")

        if self._seat_locks_active:
            identity = self._seat_identity(member_id)
            original_seat = self._game_seat_locks.get(identity)
            if original_seat is not None and original_seat != seat_index:
                raise ValueError("You can only reclaim your original seat until this game ends.")
            self._game_seat_locks[identity] = seat_index

        returning_to_unchanged_seat = (
            self._previous_seats.get(identity) == seat_index
            and self._previous_seating_sequences.get(identity) == seat.seating_sequence
        )
        if returning_to_unchanged_seat:
            selection_method = (
                "random" if random_requested and game_seat is None
                else self._previous_seat_methods.get(identity, selection_method)
            )
        else:
            self._seating_sequence += 1
            seat.seating_sequence = self._seating_sequence
        # The last player has no seat choice, even when reclaiming a random seat.
        # Capture this marker now so later departures cannot change it.
        taking_fourth_seat = self.seat_count == 4 and sum(
            existing.member_id is None for existing in self._seats
        ) == 1
        if taking_fourth_seat:
            if returning_to_unchanged_seat:
                self._seating_sequence += 1
                seat.seating_sequence = self._seating_sequence
            seat.forced_seating_order = 4
            selection_method = "manual"
        elif not returning_to_unchanged_seat:
            seat.forced_seating_order = None
        self._previous_seating_sequences[identity] = seat.seating_sequence
        self._player_queue.leave(member_id)
        self._post_game_ready_lineup = None
        if self.tournament_id:
            self.start_readiness.pop(member_id, None)
        else:
            self.start_readiness.clear()
        seat.member_id = member_id
        seat.selection_method = selection_method
        if random_requested:
            self._random_seats[identity] = seat_index
        self._previous_seats[identity] = seat_index
        self._previous_seat_methods[identity] = selection_method
        self._remove_member_from_hand_view_permissions(member_id)

        # If game was blocked due to empty seat,
        # and now all seats are filled, resume automatically
        if self._state == TableState.GAME_BLOCKED:
            if self._all_seats_filled():
                self._state = TableState.IN_GAME

        return seat_index


    def get_seat_occupant(self, seat_index: int) -> str | None:
        """Return the occupant of a valid seat for application authorization."""
        self._ensure_seat_index_valid(seat_index)
        return self._seats[seat_index].member_id


    def get_unseat_view(self):
        seated = {seat.member_id for seat in self.seats if seat.member_id}
        self.unseat_confirmations = {key: value for key, value in self.unseat_confirmations.items()
                                    if key in seated and self.get_seat_occupant(value['seat_index']) == key}
        self.unseat_cooldowns = {key: value for key, value in self.unseat_cooldowns.items() if key in seated}
        return {'confirmations': {key: dict(value) for key, value in self.unseat_confirmations.items()},
                'cooldowns': dict(self.unseat_cooldowns)}

    def request_unseat(self, seat_index, now, requester_id=None):
        self._ensure_post_game_seating_open()
        self.get_unseat_view()
        target = self.get_seat_occupant(seat_index)
        if target is None:
            return
        if self.unseat_cooldowns.get(target, 0) > now:
            raise ValueError('This player recently confirmed they are still playing.')
        if target not in self.unseat_confirmations:
            self.unseat_confirmations[target] = {'id': str(uuid4()), 'seat_index': seat_index, 'deadline': now + 30,
                                                   'requester_name': self._members[requester_id].name if requester_id else None}

    def respond_unseat(self, member_id, confirmation_id, yes, now):
        self.expire_unseat(now)
        confirmation = self.unseat_confirmations.get(member_id)
        if confirmation is None or confirmation['id'] != confirmation_id:
            raise ValueError('Unseat confirmation is no longer available.')
        if type(yes) is not bool:
            raise ValueError('A boolean response is required.')
        if yes:
            self.unassign_seat(confirmation['seat_index'])
        else:
            self.unseat_confirmations.pop(member_id)
            self.unseat_cooldowns[member_id] = now + 60

    def expire_unseat(self, now):
        self.get_unseat_view()
        for target, confirmation in list(self.unseat_confirmations.items()):
            if confirmation['deadline'] <= now:
                self.unassign_seat(confirmation['seat_index'])
        self.unseat_cooldowns = {key: value for key, value in self.unseat_cooldowns.items() if value > now}

    def unassign_seat(self, seat_index: int) -> None:
        """
        Remove a member from a seat as a domain operation.

        The application service authorizes member-initiated requests.

        Rules:
        - Seat index must be valid.
        - If seat is already empty, do nothing.
        - If a game is active, it becomes blocked.
        - If a player leaves their seat, their hand view grants are removed.
        """
        self._ensure_post_game_seating_open()

        self._ensure_seat_index_valid(seat_index)

        seat = self._seats[seat_index]

        if seat.member_id is None:
            return  # no-op

        former_player_id = seat.member_id
        self.unseat_confirmations.pop(former_player_id, None)
        self.unseat_cooldowns.pop(former_player_id, None)
        if self._active_game_id is not None:
            self._game_changed_seats.add(seat_index)

        self._post_game_ready_lineup = None
        self.start_readiness.clear()
        seat.member_id = None
        seat.selection_method = None

        # Remove permission grants from this player
        if former_player_id in self._hand_view_permissions:
            del self._hand_view_permissions[former_player_id]

        if former_player_id in self._hand_visibility_enabled:
            self._hand_visibility_enabled.discard(former_player_id)


        if self._state == TableState.IN_GAME:
            self._state = TableState.GAME_BLOCKED



    # --------------------------- Game Control -------------------------- #

    def update_rules(self, acting_member_id: str, rules: RulesT) -> None:
        """
        Update pending game rules before a game starts.

        Rules:
        - Only host may update config.
        - Config may only be updated while table is OPEN.
        - Seat-selection changes preserve occupied seats.
        """

        self._ensure_host(acting_member_id, "Only host may update config.")

        self.set_pending_rules(rules)

    def set_pending_rules(self, rules: RulesT) -> None:
        """Shared state invariant after the application service authorizes the actor."""
        self._ensure_state(TableState.OPEN, "Rules can only be updated while table is open.")
        self._pending_rules = rules

    def get_start_readiness(self, now):
        lineup = tuple(seat.member_id for seat in self.seats)
        if ((not self.tournament_id and (lineup != self.readiness_lineup or not all(lineup)))
                or self.active_game_id is not None or self.state.value != 'open'):
            self.start_readiness.clear()
        self.readiness_lineup = lineup
        self.start_readiness = {member: deadline for member, deadline in self.start_readiness.items()
                                if member in lineup and deadline > now}
        return dict(self.start_readiness)

    def prepare_game_start(self) -> int:
        """
        Validate that a game may be started and return the number
        of players that should participate.

        This method performs domain validation only.
        It does NOT create or attach a Game instance.

        Rules:
        - Table must be OPEN.
        - No active game may exist.
        - All seats must be filled.

        Returns:
        - Number of seated players.
        """
        self._ensure_post_game_seating_open()

        self._ensure_state(TableState.OPEN, "Game can only be started while table is open.")
        self._ensure_no_game_exists("Game already exists.")

        if not self._all_seats_filled():
            raise ValueError("All seats must be filled to start the game.")

        return self.seat_count



    def attach_game(self, game_id: str) -> None:
        """
        Attach an externally created Game to this table.

        This method does NOT create a Game.
        It records the game_id and transitions state.

        Rules:
        - Table must be OPEN.
        - No active game may already exist.
        - game_id must be provided by application layer.

        Effects:
        - active_game_id is set.
        - Table transitions to IN_GAME.
        """
        self._ensure_post_game_seating_open()

        self._ensure_state(TableState.OPEN, "Game can only be attached while table is open.")
        self._ensure_no_game_exists("Game already exists.")

        self.end_game_confirmation = None
        self.start_game_confirmation = None
        self._post_game_ready_lineup = None
        self._post_game_transition = None
        self._post_game_transition_id = None
        self._game_changed_seats.clear()
        self._game_seat_locks = {self._seat_identity(seat.member_id): index
                                 for index, seat in enumerate(self._seats) if seat.member_id}
        self._seat_locks_active = True
        self._active_game_id = game_id
        self._state = TableState.IN_GAME


    @property
    def game_changed_seats(self) -> frozenset[int]:
        return frozenset(self._game_changed_seats)

    def get_queue(self):
        return self._player_queue.snapshot()

    def join_queue(self, member_id):
        self._ensure_member_exists(member_id)
        if self._find_seat_by_member(member_id) is not None:
            raise ValueError('Seated players cannot challenge.')
        if member_id not in self.get_queue() and any(seat.member_id is None for seat in self._seats):
            raise ValueError('All seats must be filled before joining the queue.')
        self._player_queue.join(member_id)

    def leave_queue(self, member_id):
        self._ensure_member_exists(member_id)
        self._player_queue.leave(member_id)
        if (self._post_game_transition is not None
                and member_id in self._post_game_transition.snapshot()['challengers']):
            self._post_game_transition.withdraw(member_id)
            self._refresh_post_game_after_departure()

    def _refresh_post_game_after_departure(self):
        transition = self._post_game_transition
        if transition is not None and transition.seating_blocked and self._post_game_clock is not None:
            transition.expire(now=self._post_game_clock())
            self.consume_queue_offers()
            if not transition.seating_blocked:
                self.apply_post_game_seats()

    def consume_queue_offers(self):
        if self._post_game_transition is None:
            return
        view = self._post_game_transition.snapshot()
        for player in view['challengers']:
            decision = view['players'][player]['decision']
            if decision in ('left', 'timed_out') or (not view['seating_blocked'] and decision != 'waiting'):
                self._player_queue.leave(player)

    @property
    def post_game_transition(self) -> PostGameTransition | None:
        return self._post_game_transition

    def get_post_game_transition_view(self) -> dict | None:
        if self._post_game_transition is None:
            return None
        return dict(self._post_game_transition.snapshot(), id=self._post_game_transition_id)

    def begin_post_game_transition(self, transition: PostGameTransition, *, clock=None) -> None:
        self._ensure_no_game_exists('Close the game before player checks.')
        self._ensure_post_game_seating_open()
        if len(transition.proposed_seats) != self.seat_count:
            raise ValueError('Transition must match the table seat count.')
        self.reset_seating()
        self._post_game_clock = clock
        self._post_game_transition = transition
        self._post_game_transition_id = str(uuid4())
        self._post_game_seats_applied = False
        self._post_game_ready_lineup = None

    def apply_post_game_seats(self) -> None:
        transition = self._post_game_transition
        if transition is None or transition.seating_blocked:
            raise ValueError('Player checks are not complete.')
        if self._post_game_seats_applied:
            return
        for index, member_id in enumerate(transition.proposed_seats):
            if member_id is not None and member_id in self._members:
                self.assign_seat(member_id, index)
        self._post_game_seats_applied = True
        lineup = tuple(seat.member_id for seat in self._seats)
        if all(lineup) and lineup == transition.proposed_seats:
            self._post_game_ready_lineup = lineup

    @property
    def has_post_game_ready_lineup(self) -> bool:
        return self._post_game_ready_lineup == tuple(seat.member_id for seat in self._seats)

    def _ensure_post_game_seating_open(self) -> None:
        if self._post_game_transition is not None and self._post_game_transition.seating_blocked:
            raise ValueError('Seating is blocked during post-game player checks.')

    def detach_game(self, acting_member_id: str) -> None:
        """
        Detach current game from the table.

        Rules:
        - Only host may detach.
        - A game must exist.
        - Table returns to OPEN state.
        """

        self._ensure_host(acting_member_id, "Only host may detach the game.")
        self.release_game()

    def release_game(self) -> None:
        """Detach an existing game after application-layer authorization."""
        self._ensure_game_exists()

        self._active_game_id = None
        self.clear_game_seat_locks()
        self._state = TableState.OPEN


    def block_game(self) -> None:
        """
        Block the active game.

        Rules:
        - A game must exist.
        - Table must currently be IN_GAME.
        """

        self._ensure_game_exists()

        self._ensure_state(TableState.IN_GAME, "Game is not active.")

        self._state = TableState.GAME_BLOCKED


    def resume_game(self) -> None:
        """
        Resume a blocked game.

        Rules:
        - A game must exist.
        - Table must be GAME_BLOCKED.
        - All seats must be filled.
        """

        self._ensure_game_exists()

        self._ensure_state(TableState.GAME_BLOCKED, "Game is not blocked.")

        if not self._all_seats_filled():
            raise ValueError("Cannot resume: seats not fully populated.")

        self._state = TableState.IN_GAME

    # ---------------------- Persistence Control ---------------------- #

    def mark_persistent(self, acting_member_id: str) -> None:
        """
        Mark this table as persistent.

        Rules:
        - Only host may mark persistent.
        """
        self._ensure_host(acting_member_id, "Only host may mark table as persistent.")
        self._is_persistent = True


    def unmark_persistent(self, acting_member_id: str) -> None:
        """
        Remove persistence flag from table.

        Rules:
        - Only host may unmark persistent.
        """
        self._ensure_host(acting_member_id, "Only host may unmark table as persistent.")
        self._is_persistent = False
    
    # ---------------------- Hand Visibility Control ---------------------- #

    def enable_hand_visibility(self, acting_member_id: str) -> None:
        """
        Enable viewing of this player's hand (non-destructive).

        Rules:
        - Game must exist.
        - Acting member must be seated.
        """
        self._ensure_seated_player_in_game(acting_member_id)

        self._hand_visibility_enabled.add(acting_member_id)


    def disable_hand_visibility(self, acting_member_id: str) -> None:
        """
        Temporarily disable viewing of this player's hand.

        Rules:
        - Game must exist.
        - Acting member must be seated.
        """
        self._ensure_seated_player_in_game(acting_member_id)

        self._hand_visibility_enabled.discard(acting_member_id)

    
    # ---------------------- Hand View Permissions ---------------------- #

    def grant_hand_view(self, acting_member_id: str, viewer_id: str) -> None:
        """
        Grant a viewer permission to see the acting player's hand.

        Rules:
        - Game must exist.
        - Acting member must be seated.
        - Viewer must exist.
        - Viewer must not be seated.
        - Acting member may only grant access to their own hand.
        """

        self._ensure_valid_hand_view_pair(acting_member_id, viewer_id)

        if acting_member_id not in self._hand_view_permissions:
            self._hand_view_permissions[acting_member_id] = set()

        self._hand_visibility_enabled.add(acting_member_id)
        self._hand_view_permissions[acting_member_id].add(viewer_id)



    def revoke_hand_view(self, acting_member_id: str, viewer_id: str) -> None:
        """
        Revoke a viewer's permission to see the acting player's hand.

        Rules:
        - Game must exist.
        - Acting member must be seated.
        - Viewer must exist.
        - Viewer must not be seated.
        - Acting member may only revoke access to their own hand.
        """

        self._ensure_valid_hand_view_pair(acting_member_id, viewer_id)

        if acting_member_id not in self._hand_view_permissions:
            return  # nothing to revoke

        self._hand_view_permissions[acting_member_id].discard(viewer_id)

        # Optional cleanup: remove empty permission set
        if not self._hand_view_permissions[acting_member_id]:
            del self._hand_view_permissions[acting_member_id]


    def can_view_hand(self, player_id: str, viewer_id: str) -> bool:
        """
        Determine whether a viewer currently has permission
        to see the specified player's hand.

        Rules:
        - Both members must exist.
        - Pure read; does not enforce seating or game state.
        """

        self._ensure_member_exists(player_id)
        self._ensure_member_exists(viewer_id)

        if player_id not in self._hand_visibility_enabled:
            return False

        if self._find_seat_by_member(viewer_id) is not None:
            return False

        return viewer_id in self._hand_view_permissions.get(player_id, set())

    def get_hand_view_grants(self) -> Dict[str, list[str]]:
        """
        Return active hand-view grants keyed by player member id.
        """

        grants: Dict[str, list[str]] = {}

        for player_id, viewers in self._hand_view_permissions.items():
            if player_id not in self._hand_visibility_enabled:
                continue

            active_viewers = sorted(
                viewer_id
                for viewer_id in viewers
                if self._find_seat_by_member(viewer_id) is None
            )

            if active_viewers:
                grants[player_id] = active_viewers

        return grants

    
    # ------------------------- Internal Helpers ------------------------- #

    def _find_seat_by_member(self, member_id: str) -> Optional[int]:
        for seat in self._seats:
            if seat.member_id == member_id:
                return seat.index
        return None

    def _find_member_by_account_id(self, account_id: str | None) -> "Member | None":
        if not account_id:
            return None

        for member in self._members.values():
            if member.account_id == account_id:
                return member

        return None

    def _all_seats_filled(self) -> bool:
        """
        All current seats must be occupied.
        """
        return all(seat.member_id is not None for seat in self._seats)

    def _ensure_host(self, acting_member_id: str, message: str) -> None:
        if acting_member_id != self._host_id:
            raise PermissionError(message)

    def _ensure_game_exists(self) -> None:
        if self._active_game_id is None:
            raise ValueError("No game attached.")

    def _ensure_state(self, expected: TableState, message: str) -> None:
        if self._state != expected:
            raise ValueError(message)

    def _ensure_seat_index_valid(self, seat_index: int) -> None:
        if not (0 <= seat_index < self.seat_count):
            raise ValueError("Invalid seat index.")

    def _ensure_no_game_exists(self, message: str) -> None:
        if self._active_game_id is not None:
            raise ValueError(message)

    def _ensure_member_exists(self, member_id: str) -> None:
        if member_id not in self._members:
            raise ValueError("Member does not exist.")

    def _remove_member_from_hand_view_permissions(self, member_id: str) -> None:
        empty_player_ids: list[str] = []

        for player_id, viewers in self._hand_view_permissions.items():
            viewers.discard(member_id)
            if not viewers:
                empty_player_ids.append(player_id)

        for player_id in empty_player_ids:
            del self._hand_view_permissions[player_id]

    def _ensure_member_seated(self, member_id: str) -> None:
        if self._find_seat_by_member(member_id) is None:
            raise PermissionError("Member is not seated.")

    def _ensure_member_not_seated(self, member_id: str) -> None:
        if self._find_seat_by_member(member_id) is not None:
            raise ValueError("Member is seated.")

    def _ensure_seated_player_in_game(self, member_id: str) -> None:
        self._ensure_game_exists()
        self._ensure_member_exists(member_id)
        self._ensure_member_seated(member_id)
    
    def _ensure_valid_hand_view_pair(self, acting_member_id: str, viewer_id: str) -> None:
        self._ensure_seated_player_in_game(acting_member_id)

        self._ensure_member_exists(viewer_id)

        if acting_member_id == viewer_id:
            raise ValueError("Cannot grant or revoke hand view to self.")

        self._ensure_member_not_seated(viewer_id)


# ---------------------------- Governed Types ---------------------------- #

class Member:
    """
    Identity + role + metadata.
    No knowledge of Table.
    """
    def __init__(
        self,
        member_id: str,
        name: str,
        account_id: str | None = None,
        account_username: str | None = None,
    ):
        self.member_id = member_id
        self.name = name
        self.badge_label = None
        self.account_id = account_id
        self.account_username = account_username


class Seat:
    """
    Position container for a Member reference.
    """
    def __init__(self, index: int):
        self.index = index
        self.member_id: Optional[str] = None
        self.selection_method: Optional[str] = None
        self.seating_sequence = 0
        self.forced_seating_order: Optional[int] = None
