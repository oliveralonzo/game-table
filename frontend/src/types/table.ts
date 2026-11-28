/**
 * Table types
 * Author: Oliver Alonzo
 * Supported by ChatGPT (GPT-5)
 * Date: 2026-02-23
 * Version: 0.1
 *
 * Shared type definitions for table state across state management
 * and UI layers. Mirrors the transport-safe snapshot returned by
 * TableService.get_table_view on the backend.
 */

/**
 * Possible lifecycle states of a table.
 * Must stay aligned with backend TableState values.
 */
export type TableState = "open" | "in_game" | "game_blocked";

/**
 * Minimal member view as exposed by the backend.
 * Keyed by member_id in the TableView.members record.
 */
export interface TableMember {
    /** Display name chosen by the member. */
    name: string;
    badge_label?: string | null;

    /** Durable account id when this member is signed in, otherwise null. */
    account_id?: string | null;

    /** Username for the attached account, when signed in. */
    account_username?: string | null;
}

/**
 * Transport-safe snapshot of a table.
 *
 * This is the canonical frontend representation of table state.
 * It should match exactly what the backend emits via
 * `table:updated` (TableService.get_table_view).
 *
 * No derived UI fields should be added here.
 */
export type PostGameDecision = 'waiting' | 'ready' | 'partner_choice' | 'keep_playing' | 'team_choice' | 'accepted' | 'left' | 'timed_out';
export type PostGameTeamPreference = 'same_team' | 'mix_it_up';

export interface PostGameTransitionView {
    id: string;
    phase: 'winner_checks' | 'challenger_checks' | 'partner_selection' | 'loser_checks' | 'seating_ready';
    seating_blocked: boolean;
    previous_seats: Array<string | null>;
    previous_teams: string[];
    winners: string[];
    challengers?: string[];
    selection_candidates?: string[];
    invited_by?: Record<string, string>;
    random_invites?: string[];
    selection_notifications?: Record<string, { challenger: string; player: string; random: boolean }>;
    proposed_seats: Array<string | null>;
    players: Record<string, {
        decision: PostGameDecision;
        deadline: number | null;
        team_preference: PostGameTeamPreference | null;
    }>;
}

export interface TableView {
    tournament_table_retired?: boolean;
    tournament_progress?: { stage: string; round: number; knockout_stage: "semifinal" | "final";
        closes_at: number; assignments: Record<string, string>; tournament_url: string } | null;
    finished_game_close?: { game_id: string; deadline: number | null; reviewing: boolean; reviewed: boolean } | null;
    unseat?: { confirmations: Record<string, { id: string; seat_index: number; deadline: number; requester_name?: string | null }>; cooldowns: Record<string, number> };
    start_readiness?: Record<string, number>;
    start_game_confirmation?: { id: string; deadline: number; status: "pending" | "approved" | "cancelled"; responses: Record<string, boolean | null> } | null;
    end_game_confirmation?: { id: string; game_id: string; deadline: number; status: "pending" | "approved" | "cancelled"; responses: Record<string, boolean | null> } | null;
    host_name?: string | null;
    host_username?: string | null;
    invite_token?: string | null;
    group_name?: string | null;
    queue?: string[];
    post_game_transition?: PostGameTransitionView | null;
    instance_id?: string;
    /** Unique table identifier. */
    table_code: string;

    /** Member ID of the current host. */
    host_id: string | null;
    group_id?: string | null;
    tournament_id?: string | null;
    tournament_seat_options?: Record<string, number[]>;
    group_public_id?: string | null;
    group_member_ids?: string[];

    /**
     * All members currently associated with the table.
     * Keyed by member_id.
     */
    members: Record<string, TableMember>;

    /**
     * Positional seats by index.
     * Each entry is either a member_id or null (empty seat).
     */
    seats: Array<string | null>;
    previous_seats?: Record<string, number>;
    has_seating_history?: boolean;
    seat_orders?: (number | null)[];
    seat_selection_methods?: Array<"manual" | "random" | null>;
    game_seat_locks?: Record<string, number>;

    /** Current number of seats configured on the table. */
    seat_count: number;

    /** Current lifecycle state of the table. */
    state: TableState;

    /** Whether the table is marked persistent (survives idle cleanup). */
    is_persistent: boolean;

    /**
     * Pending rules for the next game.
     */
    pending_rules: unknown;

    /** Active game identifier, or null if no game attached. */
    active_game_id: string | null;

    /** Convenience flag indicating whether a game is attached. */
    has_game: boolean;

    /** Active hand-view grants keyed by seated player member id. */
    hand_view_grants?: Record<string, string[]>;
}

/**
 * Metadata view of a table for lobby listing.
 * Mirrors TableService.list_tables() payload.
 */
export interface TableList {
    host_username?: string | null;
    /** Unique table identifier. */
    table_code: string;

    /** Current lifecycle state of the table. */
    state: TableState;

    /** Display name of the host. */
    host_name: string | null;

    /** Number of members currently associated with the table. */
    member_count: number;

    /** Number of seats configured on the table. */
    seat_count: number;

    /** Active game identifier, or null if no game attached. */
    active_game_id: string | null;

    /** Convenience flag indicating whether a game is attached. */
    has_game: boolean;

    /** Whether the table is marked persistent. */
    is_persistent: boolean;
}
