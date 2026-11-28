import TournamentTableProgress from "game-table/components/TournamentTableProgress";
import TableActionCard from "game-table/components/TableActionCard";
import PostGameDialog from "game-table/components/PostGameDialog";
import { Check, Eye, ArrowRight, Shuffle, UserRoundPlus, X } from "lucide-react";
import InviteButton from "game-table/components/InviteButton";
import TableIdentity from "game-table/components/TableIdentity";
/**
 * TableScreen.tsx
 * Author: Oliver Alonzo
 * Supported by ChatGPT (GPT-5)
 * Date: 2026-02-23
 * Version: 0.4
 */

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTable } from "game-table/context/TableState";
import { useTableSocket } from "game-table/context/TableSocket";
import SeatsPanel, { availableSeats } from "game-table/components/SeatsPanel";
import TableFrame, {
    type TableTool,
    type TableToolRenderContext,
} from "game-table/components/TableFrame";
import TableFrameTools from "game-table/components/TableFrameTools";
import TableSponsor from "game-table/components/TableSponsor";
import TableInviteDialog from "game-table/components/TableInviteDialog";
import { useActivity } from "game-table/hooks/useActivity";
import { useTableChat } from "game-table/hooks/useTableChat";
import { useTableInvite } from "game-table/hooks/useTableInvite";
import { useTableRoomPeople } from "game-table/hooks/useTableRoomPeople";
import { useMemberNameCache } from "game-table/hooks/useMemberNameCache";
import { glassWithoutLightInsetShadow } from "game-table/styles/glass";
import type { FrontendGamePlugin } from "game-table/gamePlugin";
import PlatformSettingsPanel from "game-table/components/PlatformSettingsPanel";
import {
    Button,
    Glass,
} from "konsta/react";

type Props = {
    gamePlugin: FrontendGamePlugin;
    onOpenGame: () => void;
};

export default function TableScreen({ gamePlugin, onOpenGame }: Props) {
    const { t, i18n } = useTranslation();
    const { state } = useTable();
    const [dismissedNotice, setDismissedNotice] = useState<string | null>(null);
    const [chooserOffer, setChooserOffer] = useState<string | null>(null);
    const [actionPending, setActionPending] = useState(false);
    const [pendingChoice, setPendingChoice] = useState<boolean | null>(null);
    const pendingAction = useRef(false);
    const previousGame = useRef(state.tableView?.active_game_id);
    useEffect(() => {
        const gameId = state.tableView?.active_game_id;
        const started = gameId && gameId !== previousGame.current;
        previousGame.current = gameId;
        if (started && state.selfMemberId
            && state.tableView?.seats.includes(state.selfMemberId)) onOpenGame();
    }, [state.tableView?.active_game_id, state.selfMemberId, onOpenGame]);
    const lastReadiness = useRef<{ lineup: string; deadline: number } | null>(null);
    const [now, setNow] = useState(() => Date.now() / 1000);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now() / 1000), 250);
        return () => window.clearInterval(timer);
    }, []);
    const {
        assignSeat,
        grantHandView,
        removeMember,
        revokeHandView,
        unassignSeat,
        resetSeating,
        addSeat,
        removeSeat,
        startGameForTable,
        respondPostGame,
        setQueued,
        updateGameSettings,
        updateName,
    } = useTableSocket();
    const tableCodeForActivity = state.tableView?.table_code;
    const selfMemberIdForActivity = state.selfMemberId;
    const memberNamesById = useMemberNameCache(
        tableCodeForActivity,
        state.tableView?.members
    );
    const {
        reactions,
        emitReaction,
        removeReaction,
        messages,
        sendMessage,
    } = useActivity(
        tableCodeForActivity,
        tableCodeForActivity,
        selfMemberIdForActivity
    );
    const [activeTableTool, setActiveTableTool] = useState<TableTool | null>(null);
    const [settingsNested, setSettingsNested] = useState(false);
    const SettingsPanel = gamePlugin.SettingsPanel;

    const table = state.tableView;
    const selfId = state.selfMemberId;
    const seatingBlocked = table?.post_game_transition?.seating_blocked ?? false;
    const isHost = table !== null && selfId !== null && table.host_id === selfId;
    const canManageSeats = isHost || (!!selfId && !!table?.group_member_ids?.includes(selfId));
    const seatCount = table?.seat_count ?? 0;
    const isFourPlayer = seatCount === 4;
    const displayName = table && selfId ? table.members[selfId]?.name ?? "" : "";
    const lobbyConfig = gamePlugin.resolveSettings(table?.pending_rules);

    const seats = table?.seats.map((memberId: string | null, index: number) => ({
        name: memberId ? table.members[memberId]?.name ?? null : null,
        badge_label: memberId ? table.members[memberId]?.badge_label : undefined,
        ready: !!memberId && (table?.start_readiness?.[memberId] ?? 0) > now,
        selectionMethod: table.seat_selection_methods?.[index],
        seatingOrder: table.seat_orders?.[index],
    })) ?? [];
    const playerIndexRaw = table && selfId
        ? table.seats.findIndex((memberId) => memberId === selfId)
        : -1;
    const playerIndex = playerIndexRaw >= 0 ? playerIndexRaw : null;
    const selfIsSeated = playerIndex !== null;
    const {
        memberInitialLabels,
        seatInitialLabels,
        seatedRoster,
        viewerRoster,
        queuedRoster,
        viewerReactions,
        getRosterActions,
    } = useTableRoomPeople({
        table,
        selfId,
        isHost,
        selfIsSeated,
        t,
        reactions,
        unassignSeat,
        removeMember,
        grantHandView,
        revokeHandView,
    });
    const memberCount = seatedRoster.length + viewerRoster.length + queuedRoster.length;
    const {
        inviteCopied,
        fallbackInviteUrl,
        handleInvite,
        closeInviteFallback,
    } = useTableInvite({
        tableCode: table?.table_code,
        t,
    });
    const {
        chatDraft,
        setChatDraft,
        chatUnreadCount,
        handleSendChat,
    } = useTableChat({
        tableCode: table?.table_code,
        selfId,
        messages,
        sendMessage,
        activeTool: activeTableTool,
        ignoreSelfAliasForUnread: false,
    });

    useEffect(() => {
        const deadline = selfId ? table?.start_readiness?.[selfId] : undefined;
        if (deadline && table) {
            lastReadiness.current = {
                lineup: JSON.stringify([table.instance_id, table.seats]), deadline,
            };
        }
    }, [table?.start_readiness, table?.instance_id, table?.seats, selfId]);

    if (!table) {
        throw new Error("TableScreen requires tableView.");
    }

    if (!selfId) {
        return null;
    }

    const canStartGame =
        playerIndex !== null &&
        !seatingBlocked &&
        table.state === "open" &&
        table.seats.every((seat) => seat !== null);

    const readinessSeconds = Math.min(60, Math.max(0, Math.ceil((table.start_readiness?.[selfId] ?? 0) - now)));
    const readinessTime = `${Math.floor(readinessSeconds / 60)}:${String(readinessSeconds % 60).padStart(2, "0")}`;

    const lineupKey = JSON.stringify([table.instance_id, table.seats]);
    const readinessDeadline = table.start_readiness?.[selfId];
    const readinessExpired = !readinessDeadline && lastReadiness.current?.lineup === lineupKey
        && lastReadiness.current.deadline <= now;
    const allowedSeatIndices = table.tournament_id ? table.tournament_seat_options?.[selfId] ?? [] : undefined;
    const availableSeatIndices = availableSeats({
        seats, seatCount, playerIndex, isHost: canManageSeats, tableState: table.state,
        seatingBlocked, allowUnseatedManagement: !!table.group_id && !table.active_game_id,
        lockedSeatIndex: table.game_seat_locks?.[selfId], allowedSeatIndices,
    });
    const full = table.seats.every(seat => seat !== null);
    const hasGame = !!table.active_game_id;
    const finishedTournamentGame = hasGame && !!table.tournament_table_retired;
    const actionState = hasGame ? "playing" : !selfIsSeated ? full ? "full" : "choose"
        : !full || seatingBlocked ? "waiting" : readinessSeconds > 0 ? "confirmed"
        : readinessExpired ? "expired" : "ready";
    const transition = table.post_game_transition;
    const postGamePlayer = transition?.players[selfId];
    const notification = transition?.selection_notifications?.[selfId];
    const noticeKey = notification && transition ? JSON.stringify([transition.id, notification]) : null;
    const selectionNotice = notification && noticeKey !== dismissedNotice;
    const canQueue = !seatingBlocked && full && !selfIsSeated && !table.queue?.includes(selfId);
    const teamChoice = postGamePlayer?.decision === "team_choice";
    const keepPlaying = postGamePlayer?.decision === "keep_playing";
    const queueOffer = postGamePlayer?.decision === "ready" || (keepPlaying
        && (!!transition?.challengers?.includes(selfId) || !!transition?.invited_by?.[selfId]));
    const selectedBy = transition?.invited_by?.[selfId];
    const selectedAtRandom = transition?.random_invites?.includes(selfId);
    const partnerChoice = postGamePlayer?.decision === "partner_choice";
    const partnerOffer = partnerChoice && transition
        ? JSON.stringify([transition.id, postGamePlayer.deadline]) : null;
    const partnerChoiceExpired = partnerChoice && postGamePlayer.deadline !== null
        && postGamePlayer.deadline <= now;
    const playConfirmation = keepPlaying || queueOffer;
    const playConfirmationExpired = (playConfirmation || teamChoice) && postGamePlayer?.deadline != null
        && postGamePlayer.deadline <= now;
    const offerSeconds = Math.max(0, Math.ceil((postGamePlayer?.deadline ?? now) - now));
    const offerTime = `${Math.floor(offerSeconds / 60)}:${String(offerSeconds % 60).padStart(2, "0")}`;
    const waitingPostGame = seatingBlocked && !!postGamePlayer && !playConfirmation && !partnerChoice;
    const actionTitle = selectionNotice ? t("table.actionCard.selectionTitle") : teamChoice ? t("table.actionCard.keepPartnerTitle") : partnerChoice ? t("table.queue.choosePlayer") : queueOffer ? t("table.actionCard.playNextTitle")
        : keepPlaying ? t("table.postGame.keepPlayingQuestion")
        : waitingPostGame ? t("table.actionCard.waitingTitle") : finishedTournamentGame ? t("table.actionCard.finishedTitle") : t(`table.actionCard.${actionState === "expired" ? "ready" : actionState}Title`);
    const actionMessage = selectionNotice ? t(notification.random ? "table.queue.otherSelectedRandom" : "table.queue.otherSelected", {
        challenger: table.members[notification.challenger]?.name ?? "", player: table.members[notification.player]?.name ?? "",
    }) : teamChoice ? t("table.actionCard.keepPartnerMessage", { time: offerTime }) : partnerChoice ? t("table.actionCard.choosePartnerMessage", { time: offerTime }) : queueOffer ? t(selectedAtRandom ? "table.actionCard.randomNextMessage"
        : selectedBy ? "table.actionCard.selectedNextMessage" : "table.actionCard.playNextMessage", {
            time: offerTime, name: selectedBy ? table.members[selectedBy]?.name ?? "" : "",
        })
        : keepPlaying ? t("table.actionCard.keepPlayingMessage")
        : waitingPostGame ? t("table.postGame.waitingPlayers") : finishedTournamentGame ? t("table.actionCard.finishedMessage") : hasGame
        ? t(selfIsSeated ? "table.actionCard.playingPlayerMessage" : "table.actionCard.playingSpectatorMessage")
        : t(`table.actionCard.${actionState}Message`, { time: readinessTime });
    const actionLabel = waitingPostGame ? t("table.postGame.waitingPlayers") : finishedTournamentGame ? t("table.actionCard.result") : hasGame ? t(selfIsSeated ? "table.actionCard.game" : "table.actionCard.watch")
        : full && !selfIsSeated ? t("table.actionCard.watch")
        : !selfIsSeated ? t("table.actionCard.random")
        : readinessSeconds > 0 ? t("table.readiness.cancel") : t("table.readiness.ready");
    const ActionIcon = waitingPostGame ? Check : hasGame ? selfIsSeated ? ArrowRight : Eye
        : full && !selfIsSeated ? Eye : !selfIsSeated ? Shuffle
        : readinessSeconds > 0 ? X : Check;
    const actionDisabled = !hasGame && (selfIsSeated ? !canStartGame
        : seatingBlocked || table.state !== "open" || !availableSeatIndices.length);
    const tonalAction = !hasGame && (actionState === "choose" || readinessSeconds > 0);
    const readinessAction = !hasGame && selfIsSeated && readinessSeconds === 0;
    const performAction = () => {
        if (pendingAction.current || actionDisabled) return;
        if (hasGame) { onOpenGame(); return; }
        pendingAction.current = true;
        setActionPending(true);
        const finished = (saved: boolean, message?: string) => {
            pendingAction.current = false;
            setActionPending(false);
            if (!saved) alert(message ?? t("table.actionCard.actionError"));
        };
        if (!selfIsSeated) assignSeat(availableSeatIndices[0], "random", finished);
        else {
            if (readinessSeconds > 0) lastReadiness.current = null;
            startGameForTable(undefined, onOpenGame, finished);
        }
    };
    const answerKeepPlaying = (stay: boolean) => {
        if (!transition || pendingAction.current || playConfirmationExpired) return;
        pendingAction.current = true;
        setPendingChoice(stay);
        setActionPending(true);
        respondPostGame(transition.id, { keep_playing: stay }, saved => {
            pendingAction.current = false;
            setActionPending(false);
            setPendingChoice(null);
            if (!saved) alert(t("table.postGame.saveError"));
        });
    };
    const shufflePartner = () => {
        if (!transition || pendingAction.current || partnerChoiceExpired) return;
        pendingAction.current = true;
        setActionPending(true);
        respondPostGame(transition.id, { selected_player: "__random__" }, saved => {
            pendingAction.current = false;
            setActionPending(false);
            if (!saved) alert(t("table.postGame.saveError"));
        });
    };
    const answerTeamChoice = (same: boolean) => {
        if (!transition || pendingAction.current || playConfirmationExpired) return;
        pendingAction.current = true;
        setPendingChoice(same);
        setActionPending(true);
        respondPostGame(transition.id, { team_preference: same ? "same_team" : "mix_it_up" }, saved => {
            pendingAction.current = false;
            setActionPending(false);
            setPendingChoice(null);
            if (!saved) alert(t("table.postGame.saveError"));
        });
    };
    const queueFromNotice = () => {
        if (!canQueue || pendingAction.current) return;
        pendingAction.current = true;
        setActionPending(true);
        setQueued(true, saved => {
            pendingAction.current = false;
            setActionPending(false);
            if (saved) setDismissedNotice(noticeKey);
            else alert(t("table.queue.error"));
        });
    };
    const cardActions = selectionNotice ? [
        { key: "dismiss", label: t("table.actionCard.no"), Icon: X, tonal: true, green: false,
            disabled: false, pending: false, onClick: () => setDismissedNotice(noticeKey) },
        { key: "queue", label: t("table.queue.join"), Icon: Check, tonal: false, green: true,
            disabled: !canQueue, pending: actionPending, onClick: queueFromNotice },
    ] : teamChoice ? [
        { key: "shuffle", label: t("table.postGame.changePartner"), Icon: Shuffle, tonal: true, green: false,
            disabled: !!playConfirmationExpired, pending: actionPending && pendingChoice === false,
            onClick: () => answerTeamChoice(false) },
        { key: "keep", label: t("table.postGame.samePartner"), Icon: Check, tonal: false, green: true,
            disabled: !!playConfirmationExpired, pending: actionPending && pendingChoice === true,
            onClick: () => answerTeamChoice(true) },
    ] : partnerChoice ? [
        { key: "choose", label: t("table.queue.choosePlayer"), Icon: UserRoundPlus, tonal: true, green: false,
            disabled: !!partnerChoiceExpired, pending: false, onClick: () => setChooserOffer(partnerOffer) },
        { key: "shuffle", label: t("table.actionCard.random"), Icon: Shuffle, tonal: true, green: false,
            disabled: !!partnerChoiceExpired, pending: actionPending, onClick: shufflePartner },
    ] : playConfirmation ? [
        { key: "leave", label: queueOffer ? t("table.actionCard.no") : t("table.postGame.leave"), Icon: X, tonal: true, green: false,
            disabled: !!playConfirmationExpired, pending: actionPending && pendingChoice === false,
            onClick: () => answerKeepPlaying(false) },
        { key: "stay", label: queueOffer ? t("table.actionCard.yes") : t("table.postGame.keepPlaying"), Icon: Check, tonal: false, green: true,
            disabled: !!playConfirmationExpired, pending: actionPending && pendingChoice === true,
            onClick: () => answerKeepPlaying(true) },
    ] : [
        { key: "action", label: actionLabel, Icon: ActionIcon, tonal: tonalAction, green: readinessAction,
            disabled: actionDisabled || waitingPostGame, pending: actionPending, onClick: performAction },
    ];



    const renderToolContent = (
        tool: TableTool,
        context: TableToolRenderContext
    ) => (
        <TableFrameTools
            tool={tool}
            context={context}
            seatedRoster={seatedRoster}
            viewerRoster={viewerRoster}
            queuedRoster={queuedRoster}
            seatCount={seatCount}
            showSeatLocation={false}
            showHandViewStatus={false}
            getRosterActions={getRosterActions}
            tableCode={table.table_code}
            inviteCopied={inviteCopied}
            onInvite={handleInvite}
            renderSettings={() => (
                <PlatformSettingsPanel
                    displayName={displayName}
                    onDisplayNameChange={updateName}
                    routed
                    gameSettingsNested={settingsNested}
                    showLanguage={!gamePlugin.features.settings}
                    gameSettings={gamePlugin.features.settings ? (
                        <SettingsPanel
                            value={lobbyConfig}
                            onChange={(next: unknown) => updateGameSettings(next)}
                            readOnly={!canManageSeats || seatingBlocked || table.state !== "open"}
                            isFourPlayer={isFourPlayer}
                            seatCount={seatCount}
                            onResetSeating={canManageSeats && !seatingBlocked && !table.active_game_id ? resetSeating : undefined}
                            onAddSeat={addSeat}
                            onRemoveSeat={removeSeat}
                            title={t("table.label.game")}
                            showHeading={false}
                            displayInitialLabel={memberInitialLabels[selfId]?.label}
                            flush
                            collapsible={false}
                            embeddedGamePane
                            onNestedNavigationChange={setSettingsNested}
                            sections={{ profile: false, language: true }}
                        />
                    ) : undefined}
                />
            )}
            messages={messages}
            selfId={selfId}
            displayName={displayName}
            memberNamesById={memberNamesById}
            chatDraft={chatDraft}
            setChatDraft={setChatDraft}
            onSendChat={handleSendChat}
        />
    );

    return (
        <TableFrame
            inlinePlayConfirmation
            settingsIndicator={gamePlugin.features.settings ? gamePlugin.settingsIndicator?.(lobbyConfig, i18n.language) : undefined}
            memberCount={memberCount}
            chatUnreadCount={chatUnreadCount}
            onActiveToolChange={setActiveTableTool}
            renderToolContent={renderToolContent}
            reactions={viewerReactions}
            onEmitReaction={emitReaction}
            onRemoveReaction={removeReaction}
            accountsEnabled={gamePlugin.features.accounts}
        >
            <div className="min-w-0">
                <Glass
                    highlight={false}
                    colors={{
                        shadowIos: glassWithoutLightInsetShadow,
                    }}
                    className="w-full rounded-[28px] p-5 sm:p-6"
                >
                    <SeatsPanel
                        sizeToContent
                        readinessActive={!table.active_game_id && !seatingBlocked && table.seats.every(seat => seat !== null)}
                        seats={seats}
                        seatCount={seatCount}
                        initialLabels={seatInitialLabels}
                        playerIndex={playerIndex}
                        isHost={canManageSeats}
                        allowUnseatedManagement={!!table.group_id && !table.active_game_id}
                        tableState={table.state}
                        showSeatActions={!table.active_game_id && !seatingBlocked}
                        seatingBlocked={seatingBlocked || actionPending}
                        lockedSeatIndex={selfId ? table.game_seat_locks?.[selfId] : undefined}
                        allowedSeatIndices={table.tournament_id ? table.tournament_seat_options?.[selfId ?? ""] ?? [] : undefined}
                        onAssignSeat={assignSeat}
                        onUnassignSeat={unassignSeat}
                        showRandomSeatAction={false}
                    />
                </Glass>
                {table.tournament_progress ? <TournamentTableProgress /> : <TableActionCard title={actionTitle} message={actionMessage} actions={cardActions} pending={actionPending} />}
                <div className="mt-3 flex flex-col items-center">
                    <TableIdentity linkGroup />
                    <TableSponsor className="text-center" />
                    <InviteButton onInvite={handleInvite} inviteCopied={inviteCopied} />
                </div>
            </div>
            {partnerChoice && partnerOffer === chooserOffer && transition && <PostGameDialog
                transition={transition} selfId={selfId} showRandomChoice={false}
                onCloseChooser={() => setChooserOffer(null)}
                memberNames={Object.fromEntries(Object.entries(table.members).map(([id, member]) => [id, member.name]))}
                onRespond={(transitionId, response, onResult) => {
                    respondPostGame(transitionId, response, saved => {
                        if (saved) setChooserOffer(null);
                        onResult(saved);
                    });
                }}
            />}
            <TableInviteDialog
                fallbackInviteUrl={fallbackInviteUrl}
                onCloseInviteFallback={closeInviteFallback}
            />
        </TableFrame>
    );
}
