import { getSavedBadge } from "game-table/utils/playerInitialLabels";
import { routeInvitation } from "game-table/utils/tableRoute";
import type { PostGameTeamPreference } from 'game-table/types/table';
/**
 * TableSocket.tsx
 * Author: Oliver Alonzo
 * Supported by ChatGPT (GPT-5)
 * Date: 2026-02-23
 * Version: 0.1
 *
 * Socket infrastructure provider for table domain.
 *
 * Responsibilities:
 * - Create and own a single Socket.IO connection.
 * - Register backend event listeners.
 * - Dispatch server events into TableState reducer.
 * - Expose emit API mirroring backend contract.
 *
 * Does NOT:
 * - Derive UI state.
 * - Store table state.
 * - Contain presentation logic.
 */

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
    type ReactNode,
} from "react";
import io from "socket.io-client";
import { useTable } from "game-table/context/TableState";
import type { TableView, TableList } from "game-table/types/table";
import { useSession } from "game-table/context/SessionContext";
import { useAuthSession } from "game-table/context/AuthSessionContext";

import type { GroupActivity } from "game-table/types/groupActivity";

export type GroupPresenceSnapshot = { group_id: string; active_members: { account_id: string; table_code: string | null }[] };
export type GroupSummary = { id: string; public_id: string; name: string; member_count: number };
export type GroupTable = { instance_id: string; table_code: string; group_id: string; state: "open" | "in_game" | "game_blocked"; seat_count: number; seats: (string | null)[]; members: { member_id: string; name: string; account_username: string | null }[] };
type GroupTablesAck = { group_id: string; tables: GroupTable[] } | BackendErrorAck;
type CreateGroupTableAck = { table: GroupTable } | BackendErrorAck;
export type GroupMember = { account_id: string; username: string; name: string; badge_label?: string | null; is_self: boolean };
type GroupMembersAck = { group_id: string; members: GroupMember[] } | BackendErrorAck;
type GroupsAck = { groups: GroupSummary[] } | BackendErrorAck;

type BackendErrorAck = { error: string; code?: string; message: string };

type CreateJoinAck =
    | { table_code: string; member_id: string }
    | BackendErrorAck;

type StartGameAck =
    | { pending: true }
    | { started: true; game_id: string }
    | BackendErrorAck;

type EndGameAck =
    | { ended: true }
    | BackendErrorAck;

type DeleteTableAck =
    | { table_code: string; deleted: true }
    | BackendErrorAck;

type TableLookupAck =
    | {
        table_code: string;
        exists: boolean;
        joinable: boolean;
        account_member_name?: string | null;
    }
    | BackendErrorAck;

type TableMembershipAck =
    | {
        table_code: string;
        member: true;
        member_id: string;
        table: TableView;
    }
    | { table_code: string; member: false }
    | BackendErrorAck;

type TableRouteEntryAck =
    | { status: "member"; table_code: string }
    | { status: "guest"; table_code: string }
    | { status: "missing"; table_code: string }
    | BackendErrorAck;

type AccountView = {
    id: string;
    auth_provider: string;
    auth_subject: string;
    username: string;
    table_nickname: string | null;
    badge_label?: string | null;
    rating: number | null;
    created_at: number;
    updated_at: number;
};

type AccountAck =
    | {
        account: AccountView | null;
        history_overview?: AccountHistoryOverview | null;
    }
    | BackendErrorAck;

type AccountHistoryOverview = {
    games_played: number;
    games_won: number;
    has_teammate_records: boolean;
    has_opponent_records: boolean;
};

type UsernameAvailabilityAck =
    | {
        username: string;
        username_key: string;
        available: boolean;
    }
    | BackendErrorAck;

type DeleteAccountAck =
    | { deleted: true }
    | BackendErrorAck;

type AccountHistoryEntry = {
    game_history_id: string;
    completed_at: number;
    table_code: string;
    rounds_played: number;
    team_scores: number[];
    team_player_count: number | null;
    winning_team_index: number;
    seat_index: number;
    team_index: number;
    won: boolean;
    points_for: number;
    points_against: number;
    teammates: AccountHistoryParticipant[];
    opponents: AccountHistoryParticipant[];
};

type AccountHistoryParticipant = {
    account_id: string | null;
    username: string | null;
    display_name?: string | null;
    is_guest?: boolean;
    forfeited?: boolean;
    seat_index: number;
    team_index: number;
};

type AccountHistoryAck =
    | {
        history: AccountHistoryEntry[];
        page: number;
        page_size: number;
        has_more: boolean;
        games_played: number;
        games_won: number;
        has_teammate_records: boolean;
        has_opponent_records: boolean;
    }
    | BackendErrorAck;

type LeaderboardEntry = {
    account_id: string;
    username: string;
    games_played: number;
    games_won: number;
    win_percentage: number;
    win_streak: number;
};

type LeaderboardSort = "games_won" | "games_played" | "win_percentage";

type LeaderboardAck =
    | {
        leaderboard: LeaderboardEntry[];
        page: number;
        page_size: number;
        has_more: boolean;
    }
    | BackendErrorAck;

type PlayerRelationship = "teammates" | "opponents";
type PlayerRecordsAck =
    | {
        records: LeaderboardEntry[];
        page: number;
        page_size: number;
        has_more: boolean;
    }
    | BackendErrorAck;

type AccountStatsAck =
    | { stats: LeaderboardEntry[] }
    | BackendErrorAck;

type SocketErrorHandler = (message: string, code?: string) => void;

type TableSocketAPI = {
    isSessionReady: boolean;
    emit: (
        event: string,
        payload?: unknown,
        ack?: (response: any) => void
    ) => void;
    on: (event: string, handler: (...args: any[]) => void) => void;
    off: (event: string, handler: (...args: any[]) => void) => void;
    createTable: (
        table_code: string,
        name: string,
        onError?: SocketErrorHandler,
        onSuccess?: (table_code: string) => void
    ) => void;
    deleteTable: (
        table_code: string,
        onError?: SocketErrorHandler,
        onSuccess?: () => void
    ) => void;
    joinTable: (
        table_code: string,
        name: string,
        onError?: SocketErrorHandler,
        onSuccess?: (table_code: string) => void,
        expectedInstanceId?: string
    ) => void;
    lookupTable: (
        table_code: string,
        onResult: (response: TableLookupAck) => void
    ) => void;
    resolveTableRouteEntry: (
        table_code: string,
        onResult: (response: TableRouteEntryAck) => void
    ) => void;
    checkTableMembership: (
        table_code: string,
        onResult?: (response: TableMembershipAck) => void
    ) => void;
    updateBadge: (name: string, badgeLabel: string, onSuccess?: () => void, onError?: SocketErrorHandler) => void;
    updateName: (
        name: string,
        onSuccess?: () => void,
        onError?: SocketErrorHandler
    ) => void;
    leaveTable: (
        onError?: SocketErrorHandler,
        onSuccess?: () => void
    ) => void;
    removeMember: (member_id: string) => void;
    transferHost: (member_id: string) => void;
    addSeat: () => void;
    removeSeat: () => void;
    assignSeat: (seat_index: number, selection_method?: "manual" | "random", onResult?: (saved: boolean, message?: string) => void) => void;
    unassignSeat: (seat_index: number, onError?: SocketErrorHandler) => void;
    resetSeating: () => void;
    updateGameSettings: (settings: unknown) => void;
    startGameForTable: (
        onError?: (message: string) => void,
        onSuccess?: (gameId: string) => void,
        onResult?: (saved: boolean, message?: string) => void
    ) => void;
    respondUnseat: (confirmationId: string, yes: boolean, onResult: (saved: boolean) => void) => void;
    respondGameEnd: (confirmationId: string, yes: boolean, onResult: (saved: boolean) => void) => void;
    endGameForTable: (onError?: (message: string) => void) => void;
    setQueued: (queued: boolean, onResult: (saved: boolean) => void) => void;
    respondPostGame: (
        transitionId: string,
        response: { keep_playing: boolean } | { team_preference: PostGameTeamPreference } | { selected_player: string },
        onResult: (saved: boolean) => void,
    ) => void;
    blockGame: () => void;
    resumeGame: () => void;
    markPersistent: () => void;
    unmarkPersistent: () => void;
    enableHandVisibility: () => void;
    disableHandVisibility: () => void;
    grantHandView: (viewer_id: string) => void;
    revokeHandView: (viewer_id: string) => void;
    canViewHand: (
        table_code: string,
        player_id: string,
        viewer_id: string
    ) => void;
    getGroupActivity: (token: string, groupId: string, season: string, page: number, onResult: (response: GroupActivity | BackendErrorAck) => void) => void;
    updateGroupPresence: (token: string, groupId: string, onResult: (response: GroupPresenceSnapshot | BackendErrorAck) => void) => void;
    leaveGroupPresence: (groupId?: string) => void;
    listGroupTables: (token: string, groupId: string, onResult: (response: GroupTablesAck) => void) => void;
    createGroupTable: (token: string, groupId: string, onResult: (response: CreateGroupTableAck) => void) => void;
    listGroupMembers: (token: string, groupId: string, onResult: (response: GroupMembersAck) => void) => void;
    groupTablesVersion: number;
    groupConnectionVersion: number;
    groupRatingVisibility: Partial<Record<string, boolean>>;
    rememberGroupRatingVisibility: (groupId: string, visible: boolean) => void;
    listGroups: (token: string, onResult: (response: GroupsAck) => void) => void;
    getAccount: (
        token: string,
        onResult: (response: AccountAck) => void
    ) => void;
    checkUsernameAvailability: (
        username: string,
        onResult: (response: UsernameAvailabilityAck) => void
    ) => void;
    createAccount: (
        token: string,
        username: string,
        onResult: (response: AccountAck) => void
    ) => void;
    renameUsername: (
        token: string,
        username: string,
        onResult: (response: AccountAck) => void
    ) => void;
    updateAccountTableNickname: (
        token: string,
        tableNickname: string,
        onResult: (response: AccountAck) => void
    ) => void;
    deleteAccount: (
        token: string,
        onResult: (response: DeleteAccountAck) => void
    ) => void;
    listAccountHistory: (
        token: string,
        page: number,
        pageSize: number,
        onResult: (response: AccountHistoryAck) => void
    ) => void;
    listLeaderboard: (
        sort: LeaderboardSort,
        page: number,
        pageSize: number,
        onResult: (response: LeaderboardAck) => void
    ) => void;
    listPlayerRecords: (
        token: string,
        relationship: PlayerRelationship,
        sort: LeaderboardSort,
        page: number,
        pageSize: number,
        onResult: (response: PlayerRecordsAck) => void
    ) => void;
    listAccountStats: (
        accountIds: string[],
        onResult: (response: AccountStatsAck) => void
    ) => void;
    listTables: () => void;
};

const TableSocketContext = createContext<TableSocketAPI | undefined>(
    undefined
);

export function TableSocketProvider({ children }: { children: ReactNode }) {
    const { state, dispatch } = useTable();
    const socketRef = useRef<ReturnType<typeof io> | null>(null);
    const activeTableRef = useRef(state.tableView?.table_code);
    activeTableRef.current = state.tableView?.table_code;
    const activeGroupRef = useRef(state.tableView?.group_id);
    activeGroupRef.current = state.tableView?.group_id;
    const activeGroupMemberRef = useRef(false);
    activeGroupMemberRef.current = !!state.selfMemberId && !!state.tableView?.group_member_ids?.includes(state.selfMemberId);
    const selfMemberIdRef = useRef<string | null>(null);
    const preparingForPageUnloadRef = useRef(false);
    const presenceGroupRef = useRef<string | null>(null);
    const [isSessionReady, setIsSessionReady] = useState(false);
    const [groupTablesVersion, setGroupTablesVersion] = useState(0);
    const [groupConnectionVersion, setGroupConnectionVersion] = useState(0);
    const [groupRatingVisibility, setGroupRatingVisibility] = useState<Partial<Record<string, boolean>>>({});
    const rememberGroupRatingVisibility = useCallback((groupId: string, visible: boolean) => {
        setGroupRatingVisibility(previous => previous[groupId] === undefined
            ? { ...previous, [groupId]: visible }
            : previous);
    }, []);

    const { clientSessionId } = useSession();
    const { getAuthToken } = useAuthSession();

    useEffect(() => {
        selfMemberIdRef.current = state.selfMemberId;
    }, [state.selfMemberId]);

    useEffect(() => {
        const cancelPreparedPageUnload = () => {
            if (!preparingForPageUnloadRef.current) return;

            preparingForPageUnloadRef.current = false;
            const socket = socketRef.current;
            if (socket?.connected) {
                socket.emit("table:cancel_unload");
            }
        };

        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            if (!selfMemberIdRef.current && !presenceGroupRef.current) return;

            const socket = socketRef.current;
            if (!socket?.connected) return;

            if (!preparingForPageUnloadRef.current) {
                preparingForPageUnloadRef.current = true;
                socket.emit("table:prepare_unload");
            }

            if (selfMemberIdRef.current) {
                event.preventDefault();
                event.returnValue = true;
            }

            // Timers remain paused while the browser confirmation is open.
            // This runs only if the user chooses Stay and the page survives.
            window.setTimeout(cancelPreparedPageUnload, 0);
        };

        const onPageShow = (event: PageTransitionEvent) => {
            if (event.persisted) {
                cancelPreparedPageUnload();
            }
        };

        const onPageHide = (event: PageTransitionEvent) => {
            if (event.persisted || (!selfMemberIdRef.current && !presenceGroupRef.current)) return;

            const backendUrl = import.meta.env.VITE_SOCKET_URL || window.location.origin;
            const leaveUrl = new URL(
                "/game-table/presence/leave",
                backendUrl
            ).toString();
            navigator.sendBeacon(
                leaveUrl,
                JSON.stringify({ client_session_id: clientSessionId })
            );

            // Retain the socket close as a fallback for hosts that have not yet
            // adopted the package-owned HTTP application.
            socketRef.current?.disconnect();
        };

        window.addEventListener("beforeunload", onBeforeUnload);
        window.addEventListener("focus", cancelPreparedPageUnload);
        window.addEventListener("pagehide", onPageHide);
        window.addEventListener("pageshow", onPageShow);

        return () => {
            window.removeEventListener("beforeunload", onBeforeUnload);
            window.removeEventListener("focus", cancelPreparedPageUnload);
            window.removeEventListener("pagehide", onPageHide);
            window.removeEventListener("pageshow", onPageShow);
        };
    }, [clientSessionId]);

    useEffect(() => {
        setIsSessionReady(false);

        const socket = io(import.meta.env.VITE_SOCKET_URL || window.location.origin, {
            path: "/table",
            auth: { client_session_id: clientSessionId },
        });

        socketRef.current = socket;

        socket.on("connect", () => {
            setGroupRatingVisibility({});
            setGroupConnectionVersion(value => value + 1);
            socket.emit("table:list");
            setIsSessionReady(true);
        });

        socket.on("group:presence_left", (data: { table_code?: string }) => {
            if (data.table_code && activeTableRef.current === data.table_code) {
                dispatch({ type: "CLEAR_TABLE_VIEW" });
                dispatch({ type: "SET_SELF_MEMBER_ID", payload: null });
            }
        });
        socket.on("group:access_revoked", (data: { group_id: string }) => {
            dispatch({ type: "GROUP_ACCESS_REVOKED", payload: data.group_id });
            setGroupConnectionVersion(value => value + 1);
        });
        socket.on("domino:group_rating_visibility_changed", (data: { group_id: string; show_ratings: boolean }) => {
            setGroupRatingVisibility(previous => ({ ...previous, [data.group_id]: data.show_ratings === true }));
        });
        socket.on("group:tables_changed", () => setGroupTablesVersion(value => value + 1));
        socket.on("table:list_updated", (data: { tables: TableList[] }) => {
            dispatch({
                type: "SET_TABLE_LIST",
                payload: data.tables,
            });
        });

        socket.on("table:updated", (tableView: TableView) => {
            dispatch({
                type: "SET_TABLE_VIEW",
                payload: tableView,
            });
        });

        socket.on("table:restored", (data: { member_id: string; table: TableView }) => {
            dispatch({ type: "SET_SELF_MEMBER_ID", payload: data.member_id });
            dispatch({ type: "SET_TABLE_VIEW", payload: data.table });
        });

        socket.on("table:deleted", (data: { table_code: string }) => {
            if (activeTableRef.current !== data.table_code) return;
            clearChatStorage(data.table_code);

            dispatch({
                type: "SET_LAST_TABLE_EVENT",
                payload: { type: "deleted", table_code: data.table_code, group_id: activeGroupRef.current ?? null, group_member: activeGroupMemberRef.current },
            });

            dispatch({ type: "CLEAR_TABLE_VIEW" });
            dispatch({ type: "SET_SELF_MEMBER_ID", payload: null });
        });

        socket.on("table:removed", (data: { table_code: string; return_url?: string }) => {
            if (activeTableRef.current !== data.table_code) return;
            clearChatStorage(data.table_code);

            dispatch({
                type: "SET_LAST_TABLE_EVENT",
                payload: { type: "removed", table_code: data.table_code, return_url: data.return_url, group_id: activeGroupRef.current ?? null, group_member: activeGroupMemberRef.current },
            });

            dispatch({ type: "CLEAR_TABLE_VIEW" });
            dispatch({ type: "SET_SELF_MEMBER_ID", payload: null });
        });

        socket.on("table:replaced", (data: { table_code: string; member_id: string }) => {
            if (selfMemberIdRef.current !== data.member_id) return;

            clearChatStorage(data.table_code);

            dispatch({
                type: "SET_LAST_TABLE_EVENT",
                payload: { type: "replaced", table_code: data.table_code, group_id: activeGroupRef.current ?? null, group_member: activeGroupMemberRef.current },
            });

            dispatch({ type: "CLEAR_TABLE_VIEW" });
            dispatch({ type: "SET_SELF_MEMBER_ID", payload: null });
        });

        return () => {
            socket.disconnect();
            socketRef.current = null;
            setIsSessionReady(false);
        };
    }, [dispatch, clientSessionId]);

    const emit = useCallback((
        event: string,
        payload?: unknown,
        ack?: (response: any) => void
    ) => {
        const socket = socketRef.current;
        if (!socket) return;

        console.log("socket emit", event, payload);

        if (ack) {
            socket.emit(event, payload, ack);
        } else {
            socket.emit(event, payload);
        }
    }, []);

    const on = useCallback((
        event: string,
        handler: (...args: any[]) => void
    ) => {
        socketRef.current?.on(event, handler);
    }, []);

    const off = useCallback((
        event: string,
        handler: (...args: any[]) => void
    ) => {
        socketRef.current?.off(event, handler);
    }, []);

    function clearChatStorage(table_code?: string | null) {
        if (!table_code) return;
        sessionStorage.removeItem(`chat:${table_code}`);
        sessionStorage.removeItem(`memberNames:${table_code}`);
    }

    // --- API (identical surface to previous hook) ---

    function createTable(
        table_code: string,
        name: string,
        onError?: SocketErrorHandler,
        onSuccess?: (table_code: string) => void
    ) {
        getAuthToken()
            .catch(() => null)
            .then((authToken) => {
                emit(
                    "table:create",
                    {
                        table_code,
                        name,
                        badge_label: getSavedBadge(name),
                        ...(authToken ? { auth_token: authToken } : {}),
                    },
                    (response: CreateJoinAck) => {
                        if ("member_id" in response) {
                            dispatch({
                                type: "SET_SELF_MEMBER_ID",
                                payload: response.member_id,
                            });

                            dispatch({
                                type: "SET_LAST_TABLE_EVENT",
                                payload: null,
                            });

                            onSuccess?.(response.table_code);
                        } else if ("error" in response && onError) {
                            onError(response.message, response.code);
                        }
                    }
                );
            });
    }

    function deleteTable(
        table_code: string,
        onError?: SocketErrorHandler,
        onSuccess?: () => void
    ) {
        clearChatStorage(table_code);
        emit(
            "table:delete",
            { table_code },
            (response: DeleteTableAck) => {
                if (
                    "deleted" in response ||
                    ("error" in response && response.code === "TABLE_NOT_FOUND")
                ) {
                    dispatch({ type: "CLEAR_TABLE_VIEW" });
                    dispatch({ type: "SET_SELF_MEMBER_ID", payload: null });
                    onSuccess?.();
                } else if ("error" in response && onError) {
                    onError(response.message, response.code);
                }
            }
        );
    }

    function joinTable(
        table_code: string,
        name: string,
        onError?: SocketErrorHandler,
        onSuccess?: (table_code: string) => void,
        expectedInstanceId?: string
    ) {
        const invitation = routeInvitation(table_code);
        getAuthToken()
            .catch(() => null)
            .then((authToken) => {
                emit(
                    "table:join",
                    {
                        table_code,
                        name,
                        badge_label: getSavedBadge(name),
                        ...(expectedInstanceId ? { instance_id: expectedInstanceId } : {}),
                        ...invitation,
                        ...(authToken ? { auth_token: authToken } : {}),
                    },
                    (response: CreateJoinAck) => {
                        if ("member_id" in response) {
                            dispatch({
                                type: "SET_SELF_MEMBER_ID",
                                payload: response.member_id,
                            });

                            dispatch({
                                type: "SET_LAST_TABLE_EVENT",
                                payload: null,
                            });

                            onSuccess?.(response.table_code);
                        } else if ("error" in response && onError) {
                            onError(response.message, response.code);
                        }
                    }
                );
            });
    }

    const lookupTable = useCallback((
        table_code: string,
        onResult: (response: TableLookupAck) => void
    ) => {
        const invitation = routeInvitation(table_code);
        getAuthToken()
            .catch(() => null)
            .then((authToken) => {
                emit(
                    "table:lookup",
                    {
                        table_code,
                        ...invitation,
                        ...(authToken ? { auth_token: authToken } : {}),
                    },
                    onResult
                );
            });
    }, [emit, getAuthToken]);

    function resolveTableRouteEntry(
        table_code: string,
        onResult: (response: TableRouteEntryAck) => void
    ) {
        checkTableMembership(table_code, (membershipResponse) => {
            if ("error" in membershipResponse) {
                onResult(membershipResponse);
                return;
            }

            if (membershipResponse.member) {
                onResult({ status: "member", table_code });
                return;
            }

            lookupTable(table_code, (lookupResponse) => {
                if ("error" in lookupResponse) {
                    onResult(lookupResponse);
                    return;
                }

                if (!lookupResponse.joinable) {
                    onResult({ status: "missing", table_code });
                    return;
                }

                onResult({ status: "guest", table_code });
            });
        });
    }

    function checkTableMembership(
        table_code: string,
        onResult?: (response: TableMembershipAck) => void
    ) {
        emit(
            "table:membership",
            { table_code, ...routeInvitation(table_code) },
            (response: TableMembershipAck) => {
                if ("member" in response && response.member) {
                    dispatch({ type: "SET_SELF_MEMBER_ID", payload: response.member_id });
                    dispatch({ type: "SET_TABLE_VIEW", payload: response.table });
                    dispatch({ type: "SET_LAST_TABLE_EVENT", payload: null });
                }

                onResult?.(response);
            }
        );
    }

    function updateBadge(name: string, badgeLabel: string, onSuccess?: () => void, onError?: SocketErrorHandler) {
        getAuthToken().then(authToken => emit("table:update_badge", { name, badge_label: badgeLabel, auth_token: authToken }, (response: any) => {
            if (response?.updated) onSuccess?.();
            else if (response?.error) onError?.(response.message, response.code);
        })).catch(() => onError?.("Could not save badge. Try again."));
    }

    function updateName(
        name: string,
        onSuccess?: () => void,
        onError?: SocketErrorHandler
    ) {
        getAuthToken().then((authToken) => {
            emit(
                "table:update_name",
                { name, auth_token: authToken },
                (response: any) => {
                    if (response?.updated) {
                        onSuccess?.();
                    } else if (response?.error && onError) {
                        onError(response.message, response.code);
                    }
                }
            );
        });
    }

    function leaveTable(
        onError?: SocketErrorHandler,
        onSuccess?: () => void
    ) {
        emit("table:leave", {}, (response: any) => {
            if (response?.left) {
                clearChatStorage(response.table_code);

                dispatch({ type: "CLEAR_TABLE_VIEW" });
                dispatch({ type: "SET_SELF_MEMBER_ID", payload: null });
                onSuccess?.();
            } else if (response?.error && onError) {
                onError(response.message, response.code);
            }
        });
    }

    function removeMember(member_id: string) {
        emit("table:remove_member", { member_id });
    }

    function transferHost(member_id: string) {
        emit("table:transfer_host", { member_id });
    }

    function setQueued(queued: boolean, onResult: (saved: boolean) => void) {
        const socket = socketRef.current;
        if (!socket?.connected) { onResult(false); return; }
        socket.timeout(5000).emit(queued ? 'table:queue_join' : 'table:queue_leave', {},
            (error: Error | null, ack: { updated?: boolean; error?: string } | undefined) => {
                onResult(!error && ack?.updated === true && !ack.error);
            });
    }

    function respondPostGame(
        transitionId: string,
        response: { keep_playing: boolean } | { team_preference: PostGameTeamPreference } | { selected_player: string },
        onResult: (saved: boolean) => void,
    ) {
        const socket = socketRef.current;
        if (!socket?.connected) { onResult(false); return; }
        const event = 'keep_playing' in response
            ? 'table:post_game_keep_playing' : 'selected_player' in response
                ? 'table:post_game_player_choice' : 'table:post_game_team_choice';
        // Never buffer an expiring choice while disconnected; bound pending UI.
        socket.timeout(5000).emit(event, { transition_id: transitionId, ...response },
            (error: Error | null, ack: { updated?: boolean; error?: string } | undefined) => {
                onResult(!error && ack?.updated === true && !ack.error);
            });
    }

    function addSeat() {
        emit("table:add_seat");
    }

    function removeSeat() {
        emit("table:remove_seat");
    }

    function assignSeat(seat_index: number, selection_method: "manual" | "random" = "manual",
                        onResult?: (saved: boolean, message?: string) => void) {
        const socket = socketRef.current;
        if (!socket?.connected) { onResult?.(false); return; }
        socket.timeout(8000).emit("table:assign_seat", { seat_index, selection_method },
            (error: Error | null, response?: { assigned?: boolean } | BackendErrorAck) => {
                if (error || !response) { onResult?.(false); return; }
                if ("error" in response) onResult?.(false, response.message);
                else onResult?.(response.assigned === true);
            });
    }

    function resetSeating() {
        emit("table:reset_seating");
    }

    function unassignSeat(seat_index: number, onError?: SocketErrorHandler) {
        emit("table:unassign_seat", { seat_index }, (response?: { unassigned?: boolean } | BackendErrorAck) => {
            if (response && "error" in response) onError?.(response.message, response.code);
        });
    }

    function updateGameSettings(settings: unknown) {
        emit("table:update_rules", { rules: settings });
    }

    function startGameForTable(
        onError?: (message: string) => void,
        onSuccess?: (gameId: string) => void,
        onResult?: (saved: boolean, message?: string) => void
    ) {
        const socket = socketRef.current;
        if (!socket?.connected) { onResult?.(false); return; }
        socket.timeout(8000).emit("table:start_game", {},
            (error: Error | null, response?: StartGameAck) => {
                if (error || !response) { onResult?.(false); return; }
                if ("error" in response) {
                    if (onResult) onResult(false, response.message);
                    else onError?.(response.message);
                    return;
                }
                onResult?.(true);
                if ("started" in response) onSuccess?.(response.game_id);
            });
    }

    function respondUnseat(confirmationId: string, yes: boolean, onResult: (saved: boolean) => void) {
        const socket = socketRef.current;
        if (!socket?.connected) { onResult(false); return; }
        socket.timeout(5000).emit('table:unseat_response', { confirmation_id: confirmationId, yes },
            (error: Error | null, ack: { saved?: boolean; error?: string } | undefined) => {
                onResult(!error && ack?.saved === true && !ack.error);
            });
    }

    function respondGameEnd(confirmationId: string, yes: boolean, onResult: (saved: boolean) => void) {
        const socket = socketRef.current;
        if (!socket?.connected) { onResult(false); return; }
        socket.timeout(5000).emit('table:end_game_response', { confirmation_id: confirmationId, yes },
            (error: Error | null, ack: { updated?: boolean; error?: string } | undefined) => {
                onResult(!error && ack?.updated === true && !ack.error);
            });
    }

    function endGameForTable(onError?: (message: string) => void) {
        emit(
            "table:end_game",
            {},
            (response: EndGameAck) => {
                if ("error" in response && onError) {
                    onError(response.message);
                }
            }
        );
    }

    function blockGame() {
        emit("table:block_game");
    }

    function resumeGame() {
        emit("table:resume_game");
    }

    function markPersistent() {
        emit("table:mark_persistent");
    }

    function unmarkPersistent() {
        emit("table:unmark_persistent");
    }

    function enableHandVisibility() {
        emit("table:enable_hand_visibility");
    }

    function disableHandVisibility() {
        emit("table:disable_hand_visibility");
    }

    function grantHandView(viewer_id: string) {
        emit("table:grant_hand_view", { viewer_id });
    }

    function revokeHandView(viewer_id: string) {
        emit("table:revoke_hand_view", { viewer_id });
    }

    function canViewHand(
        table_code: string,
        player_id: string,
        viewer_id: string
    ) {
        emit("table:can_view_hand", {
            table_code,
            player_id,
            viewer_id,
        });
    }

    const getGroupActivity = useCallback((token: string, groupId: string, season: string, page: number, onResult: (response: GroupActivity | BackendErrorAck) => void) => {
        const socket = socketRef.current;
        const failure = { error: "ConnectionError", message: "Could not load group activity." };
        if (!socket?.connected) { onResult(failure); return; }
        socket.timeout(10000).emit("group:activity", { token, group_id: groupId, season, page }, (error: Error | null, response: GroupActivity | BackendErrorAck) => {
            onResult(error || !response ? failure : response);
        });
    }, []);
    const updateGroupPresence = useCallback((token: string, groupId: string, onResult: (response: GroupPresenceSnapshot | BackendErrorAck) => void) => {
        const socket = socketRef.current;
        const failure = { error: "ConnectionError", message: "Could not refresh group presence." };
        if (!socket?.connected) { onResult(failure); return; }
        socket.timeout(10000).emit("group:presence", { token, group_id: groupId }, (error: Error | null, response: GroupPresenceSnapshot | BackendErrorAck) => {
            if (!error && response && !("error" in response)) presenceGroupRef.current = groupId;
            onResult(error || !response ? failure : response);
        });
    }, []);
    const leaveGroupPresence = useCallback((groupId?: string) => {
        if (!groupId || presenceGroupRef.current === groupId) presenceGroupRef.current = null;
        // Do not queue a stale leave across a reconnect.
        if (socketRef.current?.connected) socketRef.current.emit("group:presence_leave", { group_id: groupId });
    }, []);
    const listGroupTables = useCallback((token: string, groupId: string, onResult: (response: GroupTablesAck) => void) => {
        const socket = socketRef.current;
        const failure = { error: "ConnectionError", message: "Could not load tables." };
        if (!socket?.connected) { onResult(failure); return; }
        socket.timeout(10000).emit("group:tables", { token, group_id: groupId }, (error: Error | null, response: GroupTablesAck) => {
            onResult(error || !response ? failure : response);
        });
    }, []);
    const createGroupTable = useCallback((token: string, groupId: string, onResult: (response: CreateGroupTableAck) => void) => {
        const socket = socketRef.current;
        const failure = { error: "ConnectionError", message: "Could not create table." };
        if (!socket?.connected) { onResult(failure); return; }
        socket.timeout(10000).emit("group:create_table", { token, group_id: groupId }, (error: Error | null, response: CreateGroupTableAck) => {
            onResult(error || !response ? failure : response);
        });
    }, []);

    const listGroupMembers = useCallback((token: string, groupId: string, onResult: (response: GroupMembersAck) => void) => {
        const socket = socketRef.current;
        const failure = { error: "ConnectionError", message: "Could not load members." };
        if (!socket?.connected) { onResult(failure); return; }
        socket.timeout(10000).emit("group:members", { token, group_id: groupId }, (error: Error | null, response: GroupMembersAck) => {
            onResult(error || !response ? failure : response);
        });
    }, []);

    const listGroups = useCallback((token: string, onResult: (response: GroupsAck) => void) => {
        const socket = socketRef.current;
        const failure = { error: "ConnectionError", message: "Could not load groups." };
        if (!socket?.connected) { onResult(failure); return; }
        // Token-bearing requests bypass the generic emit logger and are bounded.
        socket.timeout(10000).emit("group:list", { token }, (error: Error | null, response: GroupsAck) => {
            onResult(error || !response ? failure : response);
        });
    }, []);

    const getAccount = useCallback((
        token: string,
        onResult: (response: AccountAck) => void
    ) => {
        emit("account:me", { token }, onResult);
    }, [emit]);

    function checkUsernameAvailability(
        username: string,
        onResult: (response: UsernameAvailabilityAck) => void
    ) {
        emit("account:username_available", { username }, onResult);
    }

    function createAccount(
        token: string,
        username: string,
        onResult: (response: AccountAck) => void
    ) {
        emit("account:create", { token, username }, onResult);
    }

    function renameUsername(
        token: string,
        username: string,
        onResult: (response: AccountAck) => void
    ) {
        emit("account:rename_username", { token, username }, onResult);
    }

    function updateAccountTableNickname(
        token: string,
        tableNickname: string,
        onResult: (response: AccountAck) => void
    ) {
        emit(
            "account:update_table_nickname",
            { token, table_nickname: tableNickname },
            onResult
        );
    }

    function deleteAccount(
        token: string,
        onResult: (response: DeleteAccountAck) => void
    ) {
        emit("account:delete", { token }, onResult);
    }

    const listAccountHistory = useCallback((
        token: string,
        page: number,
        pageSize: number,
        onResult: (response: AccountHistoryAck) => void
    ) => {
        emit(
            "account:history",
            { token, page, page_size: pageSize },
            onResult
        );
    }, [emit]);

    const listLeaderboard = useCallback((
        sort: LeaderboardSort,
        page: number,
        pageSize: number,
        onResult: (response: LeaderboardAck) => void
    ) => {
        emit(
            "account:leaderboard",
            { sort, page, page_size: pageSize },
            onResult
        );
    }, [emit]);

    const listPlayerRecords = useCallback((
        token: string,
        relationship: PlayerRelationship,
        sort: LeaderboardSort,
        page: number,
        pageSize: number,
        onResult: (response: PlayerRecordsAck) => void
    ) => {
        emit(
            "account:player_records",
            { token, relationship, sort, page, page_size: pageSize },
            onResult
        );
    }, [emit]);

    const listAccountStats = useCallback((
        accountIds: string[],
        onResult: (response: AccountStatsAck) => void
    ) => {
        emit("account:stats", { account_ids: accountIds }, onResult);
    }, [emit]);

    function listTables() {
        emit("table:list");
    }

    const api: TableSocketAPI = {
        isSessionReady,
        emit,
        on,
        off,
        createTable,
        deleteTable,
        joinTable,
        lookupTable,
        resolveTableRouteEntry,
        checkTableMembership,
        updateName,
        updateBadge,
        leaveTable,
        removeMember,
        transferHost,
        addSeat,
        removeSeat,
        assignSeat,
        respondPostGame,
        setQueued,
        unassignSeat,
        resetSeating,
        updateGameSettings,
        startGameForTable,
        endGameForTable,
        respondGameEnd,
        respondUnseat,
        blockGame,
        resumeGame,
        markPersistent,
        unmarkPersistent,
        enableHandVisibility,
        disableHandVisibility,
        grantHandView,
        revokeHandView,
        canViewHand,
        getGroupActivity,
        updateGroupPresence, leaveGroupPresence,
        listGroupTables,
        createGroupTable,
        listGroupMembers,
        groupTablesVersion,
        groupConnectionVersion,
        groupRatingVisibility,
        rememberGroupRatingVisibility,
        listGroups,
        getAccount,
        checkUsernameAvailability,
        createAccount,
        renameUsername,
        updateAccountTableNickname,
        deleteAccount,
        listAccountHistory,
        listLeaderboard,
        listPlayerRecords,
        listAccountStats,
        listTables,
    };

    return (
        <TableSocketContext.Provider value={api}>
            {children}
        </TableSocketContext.Provider>
    );
}

export function useTableSocket() {
    const ctx = useContext(TableSocketContext);
    if (!ctx) {
        throw new Error("useTableSocket must be used within TableSocketProvider");
    }
    return ctx;
}
