import TableActionCard, { type TableAction } from "game-table/components/TableActionCard";
import GroupActivityTabs, { type GroupActivityView } from "game-table/components/GroupActivityTabs";
import GroupHistoryPreview from "game-table/components/GroupHistoryPreview";
import type { GroupActivity } from "game-table/types/groupActivity";
import InviteButton from "game-table/components/InviteButton";
import TableInviteDialog from "game-table/components/TableInviteDialog";
import { useTableInvite } from "game-table/hooks/useTableInvite";
import LeaderboardContent, { LEADERBOARD_PAGE_SIZE, type LeaderboardEntry } from "game-table/components/LeaderboardContent";
import TableCards from "game-table/components/TableCards";
import { encodeTableCodePath } from "game-table/utils/tableRoute";
import type { GroupTable } from "game-table/context/TableSocket";
import PostGameDialog from "game-table/components/PostGameDialog";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import AppLoadingScreen from "game-table/components/AppLoadingScreen";
import TableIdentityBadge from "game-table/components/TableIdentityBadge";
import { Button, Card, Dialog, DialogButton, Glass, List, ListItem } from "konsta/react";
import { CalendarDays, Check, CircleHelp, Plus, X, ArrowRight, UserRoundPlus, Shuffle, Eye } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuthSession } from "game-table/context/AuthSessionContext";
import { useTableSocket } from "game-table/context/TableSocket";
import type { FrontendGamePlugin } from "game-table/gamePlugin";

import { parseSpanishTournamentDate, formatSpanishTournamentDate } from "game-table/utils/tournamentDate";

import { glassWithoutLightInsetShadow } from "game-table/styles/glass";
import DismissibleNotice from "game-table/components/DismissibleNotice";
import { withAttendanceResponse, type AttendanceResponse, type AttendancePerson } from "game-table/utils/tournamentAttendance";
import LobbyRoster, { type RosterPerson } from "game-table/components/LobbyRoster";
import { buildInitialLabelsById } from "game-table/utils/playerInitialLabels";
import type { GroupMember } from "game-table/context/TableSocket";
import TournamentCreateSheet from "game-table/components/TournamentCreateSheet";

type Tournament = { id: string; scheduled_at: number; rules: unknown; status: "scheduled"; stage?: string; check_in_opens_at?: number; check_in_open?: boolean; checked_in?: boolean; checked_in_count?: number; can_start?: boolean; is_participant?: boolean; round_role?: "bye" | "waiting"; standings?: Omit<LeaderboardEntry, "username">[]; bracket?: { stage: "semifinal" | "final"; pairs: (string[] | null)[]; scores: number[] | null; games?: [number, number][]; live_score?: [number, number] | null; table_code: string | null }[]; round?: number; can_enter_late?: boolean; champions?: string[]; draft_prompt?: { slot: number; decision: "ready" | "partner_choice"; deadline: number; captain?: string; candidates?: string[] }; tables?: GroupTable[]; assignment?: { id: string; table_code: string; deadline: number; backup?: boolean } | null; readiness_deadline?: number | null; readiness_id?: string; awaiting_response?: boolean; attendance_intent_count?: number | null; attendance_intent?: boolean; attendance_response?: "yes" | "maybe" | "no" | null; attendance_maybe_count?: number; attendance_roster?: AttendancePerson[] };
type GroupSettings = { rules: unknown; can_edit: boolean };

export default function GroupTournaments({ groupId, groupUrl, groupName, groupMembers, gamePlugin, onTournamentRules }: {
    groupId: string; groupUrl: string; groupName: string; groupMembers: GroupMember[]; gamePlugin: FrontendGamePlugin;
    onTournamentRules: (settings: { id: string; rules: unknown }) => void;
}) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { tournamentId } = useParams();
    const inviteText = t("groups.tournaments.inviteShareText", { group: groupName });
    const { handleInvite, inviteCopied, fallbackInviteUrl, closeInviteFallback } = useTableInvite({
        pageShareText: inviteText,
        pageUrl: tournamentId ? `${groupUrl}/tournaments/${encodeURIComponent(tournamentId)}` : undefined,
        t,
    });
    const { getAuthToken } = useAuthSession();
    const { emit, on, off, joinTable, groupConnectionVersion } = useTableSocket();
    const [settings, setSettings] = useState<GroupSettings | null>(null);
    const [tournaments, setTournaments] = useState<Tournament[] | null>(null);
    const [selected, setSelected] = useState<Tournament | null>(null);
    const [activityView, setActivityView] = useState<GroupActivityView>("standings");
    const [historyPage, setHistoryPage] = useState(1);
    const historyKey = JSON.stringify([tournamentId, historyPage]);
    const [historyPages, setHistoryPages] = useState<Record<string, GroupActivity["history"]>>({});
    const [historyStatus, setHistoryStatus] = useState({ key: "", loading: true, error: false });
    const historyLoading = historyStatus.key !== historyKey || historyStatus.loading;
    const historyError = historyStatus.key === historyKey && historyStatus.error;
    useEffect(() => {
        setActivityView("standings");
        setHistoryPage(1);
    }, [tournamentId]);
    useEffect(() => {
        if (selected?.id === tournamentId && selected) {
            onTournamentRules({ id: selected.id, rules: selected.rules });
        }
    }, [selected, tournamentId, onTournamentRules]);
    const [rules, setRules] = useState<unknown>(null);
    const [date, setDate] = useState("");
    const [spanishDate, setSpanishDate] = useState("");
    const datePicker = useRef<HTMLInputElement>(null);
    const [time, setTime] = useState("");
    const timeZoneId = useId();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const enteredDate = new Date(`${date}T${time}`);
    const zoneReference = Number.isFinite(enteredDate.getTime()) ? enteredDate : new Date();
    const zoneOffset = new Intl.DateTimeFormat(i18n.language, { timeZone, timeZoneName: "shortOffset" })
        .formatToParts(zoneReference).find(part => part.type === "timeZoneName")?.value ?? "";
    const zoneLabel = `${timeZone} (${zoneOffset})`;
    const isSpanish = i18n.language.toLowerCase().startsWith("es");
    const [savingIntent, setSavingIntent] = useState(false);
    const pendingIntent = useRef(false);
    const readVersion = useRef(0);
    const activeTournamentId = useRef(tournamentId);
    activeTournamentId.current = tournamentId;
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [refresh, setRefresh] = useState(0);
    const isCreating = tournamentId === "new";
    useEffect(() => {
        const update = (event: { group_id: string }) => {
            if (event.group_id === groupId) setRefresh(value => value + 1);
        };
        const refocus = () => setRefresh(value => value + 1);
        on("tournament:updated", update);
        window.addEventListener("focus", refocus);
        return () => { off("tournament:updated", update); window.removeEventListener("focus", refocus); };
    }, [on, off, groupId]);
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (isCreating) return;
        const update = () => setNow(Date.now());
        update();
        const timer = window.setInterval(update, 1000);
        window.addEventListener("focus", update);
        return () => { window.clearInterval(timer); window.removeEventListener("focus", update); };
    }, [isCreating]);
    const countdown = (scheduledAt: number) => {
        if (scheduledAt <= now) return t("groups.tournaments.awaitingStart");
        const remaining = scheduledAt - now;
        const [unit, milliseconds] = remaining >= 86_400_000 ? ["day", 86_400_000]
            : remaining >= 3_600_000 ? ["hour", 3_600_000]
            : remaining >= 60_000 ? ["minute", 60_000]
            : ["second", 1_000];
        const duration = new Intl.NumberFormat(i18n.language, { style: "unit", unit, unitDisplay: "narrow" })
            .format(Math.max(1, Math.floor(remaining / milliseconds)));
        return t("groups.tournaments.startsIn", { duration });
    };
    const request = useCallback(async <T,>(event: string, data: object = {}): Promise<T> => {
        const token = await getAuthToken();
        if (!token) throw new Error();
        return new Promise((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error()), 12000);
            emit(event, { token, group_id: groupId, ...data }, (response: T | { error: string }) => {
                window.clearTimeout(timer);
                if (!response || (typeof response === "object" && "error" in response)) reject(new Error());
                else resolve(response as T);
            });
        });
    }, [getAuthToken, emit, groupId]);
    useEffect(() => {
        if (pendingIntent.current) return;
        let current = true;
        const version = ++readVersion.current;
        setError(null);
        Promise.all([
            request<GroupSettings>("group:settings"),
            tournamentId && !isCreating
                ? request<{ tournament: Tournament }>("tournament:get", { tournament_id: tournamentId })
                : request<{ tournaments: Tournament[] }>("tournament:list"),
        ]).then(([groupSettings, response]) => {
            if (!current || version !== readVersion.current) return;
            setSettings(groupSettings);
            if ("tournament" in response) setSelected(response.tournament);
            else setTournaments(response.tournaments);
        }).catch(() => { if (current && version === readVersion.current) setError(t("groups.tournaments.loadError")); });
        return () => { current = false; };
    }, [request, tournamentId, isCreating, groupConnectionVersion, refresh, t]);
    useEffect(() => {
        if (isCreating) {
            const nextHour = new Date();
            nextHour.setHours(nextHour.getHours() + 1, 0, 0, 0);
            const initialDate = [nextHour.getFullYear(), String(nextHour.getMonth() + 1).padStart(2, "0"), String(nextHour.getDate()).padStart(2, "0")].join("-");
            setRules(null); setDate(initialDate); setSpanishDate(formatSpanishTournamentDate(initialDate));
            setTime(`${String(nextHour.getHours()).padStart(2, "0")}:00`);
        }
    }, [isCreating]);
    useEffect(() => {
        if (!tournamentId || isCreating) return;
        let current = true;
        setHistoryStatus({ key: historyKey, loading: true, error: false });
        request<{ history: GroupActivity["history"] }>("tournament:history", {
            tournament_id: tournamentId, page: historyPage,
        }).then(result => {
            if (!current) return;
            setHistoryPages(pages => ({ ...pages, [historyKey]: result.history }));
            setHistoryStatus({ key: historyKey, loading: false, error: false });
        }).catch(() => {
            if (current) setHistoryStatus({ key: historyKey, loading: false, error: true });
        });
        return () => { current = false; };
    }, [request, tournamentId, isCreating, historyKey, historyPage, refresh, groupConnectionVersion]);
    const back = () => navigate(groupUrl, { state: { groupPlayMode: "tournaments" } });
    const formatTitleDate = (timestamp: number) => {
        const parts = new Intl.DateTimeFormat(i18n.language, {
            month: "short", day: "numeric", year: "numeric",
        }).formatToParts(timestamp);
        const month = (parts.find(part => part.type === "month")?.value ?? "").replace(/\.$/, "");
        const day = parts.find(part => part.type === "day")?.value ?? "";
        const year = parts.find(part => part.type === "year")?.value ?? "";
        return `${month.charAt(0).toLocaleUpperCase(i18n.language)}${month.slice(1)}. ${day}, ${year}`;
    };
    const formatTime = (timestamp: number) => {
        const value = new Intl.DateTimeFormat(i18n.language, {
            hour: "numeric", minute: "2-digit", hour12: true,
        }).formatToParts(timestamp).map(part => part.type === "dayPeriod"
            ? part.value.replace(/[.\s\u00a0\u202f]/g, "").toLowerCase() : part.value).join("");
        const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
            .formatToParts(timestamp).find(part => part.type === "timeZoneName")?.value ?? timeZone;
        return t("groups.tournaments.localTime", { time: value, zone });
    };
    const formatDate = (timestamp: number) => `${new Intl.DateTimeFormat(i18n.language, {
        year: "numeric", month: "short", day: "numeric",
    }).format(timestamp)} · ${formatTime(timestamp)}`;
    const create = async (event: React.FormEvent) => {
        event.preventDefault();
        if (saving || !settings?.can_edit) return;
        const scheduledAt = new Date(`${date}T${time}`).getTime();
        if (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now()
            || enteredDate.getHours() !== Number(time.split(":")[0])
            || enteredDate.getMinutes() !== Number(time.split(":")[1])) {
            setError(t("groups.tournaments.futureError")); return;
        }
        setSaving(true); setError(null);
        try {
            const response = await request<{ tournament: Tournament }>("tournament:create", {
                scheduled_at: scheduledAt, rules: rules ?? settings.rules,
            });
            navigate(`${groupUrl}/tournaments/${encodeURIComponent(response.tournament.id)}`, { replace: true });
        } catch { setError(t("groups.tournaments.createError")); }
        finally { setSaving(false); }
    };
    const saveIntent = async (attendanceResponse: AttendanceResponse) => {
        if (!selected || pendingIntent.current || selected.attendance_response === attendanceResponse) return;
        const previous = selected;
        pendingIntent.current = true;
        ++readVersion.current;
        const self = groupMembers.find(member => member.is_self);
        setSelected(withAttendanceResponse(previous, attendanceResponse, self ? { ...self, is_self: true } : undefined));
        setSavingIntent(true); setError(null);
        let committed = false;
        try {
            const result = await request<{ tournament: Tournament }>("tournament:set_attendance_intent", {
                tournament_id: previous.id, response: attendanceResponse,
            });
            committed = true;
            if (activeTournamentId.current === previous.id) setSelected(result.tournament);
        } catch {
            if (activeTournamentId.current === previous.id) {
                setSelected(previous);
                setError(t("groups.tournaments.intentError"));
            }
        } finally {
            ++readVersion.current;
            pendingIntent.current = false;
            setSavingIntent(false);
            if (committed || activeTournamentId.current !== previous.id) setRefresh(value => value + 1);
        }
    };
    const roster = selected?.attendance_roster ?? [];
    const badges = buildInitialLabelsById(groupMembers.map(person => ({ id: person.account_id, name: person.name, badge_label: person.badge_label })));
    const attendancePeople: RosterPerson[] = [...roster]
        .sort((a, b) => a.name.localeCompare(b.name, i18n.language))
        .map(person => ({ id: person.account_id, name: person.name, accountUsername: person.username,
            initialLabel: badges[person.account_id]?.label, isSelf: person.is_self, isHost: false, hasSeat: false,
            statusIndicator: <span role="img" aria-label={t(person.response === "yes" ? "groups.tournaments.acceptedStatus" : person.response === "maybe" ? "groups.tournaments.tentativeStatus" : "groups.tournaments.declinedStatus")}
                className={person.response === "yes" ? "text-green-600 dark:text-green-400" : person.response === "maybe" ? "text-amber-600 dark:text-amber-400" : "text-red-600 dark:text-red-400"}>
                {person.response === "yes" ? <Check size={20} aria-hidden="true" /> : person.response === "maybe" ? <CircleHelp size={20} aria-hidden="true" /> : <X size={20} aria-hidden="true" />}
            </span> }));
    const [starting, setStarting] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const canDelete = Boolean(settings?.can_edit && selected?.id === tournamentId
        && selected?.status === "scheduled" && (!selected.stage || selected.stage === "scheduled")
        && !selected.readiness_deadline);
    const deleteTournament = async () => {
        if (!canDelete || !deleteTarget || deleteTarget !== selected?.id || deleting || starting) return;
        setDeleting(true);
        setError(null);
        try {
            await request<{ deleted: boolean }>("tournament:delete", { tournament_id: deleteTarget });
            if (activeTournamentId.current === deleteTarget) {
                navigate(groupUrl, { replace: true, state: { groupPlayMode: "tournaments" } });
            }
        } catch {
            if (activeTournamentId.current === deleteTarget) setError(t("groups.tournaments.deleteError"));
        } finally {
            setDeleting(false);
            setDeleteTarget(null);
        }
    };
    const start = async () => {
        if (!selected || starting) return;
        setStarting(true);
        setError(null);
        try {
            const result = await request<{ tournament: Tournament }>("tournament:start", { tournament_id: selected.id });
            setSelected(result.tournament);
        } catch { setError(t("groups.tournaments.startError")); }
        finally { setStarting(false); }
    };
    useEffect(() => {
        if (!tournamentId || isCreating) return;
        const refreshView = () => setRefresh(value => value + 1);
        const handle = window.setInterval(refreshView, 10000);
        return () => {
            window.clearInterval(handle);
            emit("tournament:leave_view", { tournament_id: tournamentId });
        };
    }, [tournamentId, isCreating, emit]);
    const [cardPending, setCardPending] = useState(false);
    const [draftChooser, setDraftChooser] = useState<string | null>(null);
    const enterTable = (code: string, done: (ok: boolean) => void = () => {}) => {
        const self = groupMembers.find(member => member.is_self);
        if (!self) { done(false); return; }
        joinTable(code, self.name, () => {
            setError(t("groups.tables.enterError"));
            done(false);
        }, tableCode => {
            done(true);
            navigate(encodeTableCodePath(tableCode), { state: { returnToTournament: `${groupUrl}/tournaments/${tournamentId}` } });
        });
    };
    const draftOffer = selected?.draft_prompt ? JSON.stringify([selected.id, selected.draft_prompt.slot, selected.draft_prompt.deadline]) : null;
    const draftSeconds = Math.max(0, Math.ceil(((selected?.draft_prompt?.deadline ?? Date.now()) - Date.now()) / 1000));
    const draftTime = `${Math.floor(draftSeconds / 60)}:${String(draftSeconds % 60).padStart(2, "0")}`;
    const draftExpired = !!selected?.draft_prompt && selected.draft_prompt.deadline <= Date.now();
    const roundLabel = t("groups.tournaments.roundOne", { round: selected?.round || 1 });
    const scheduled = !!selected && (!selected.stage || selected.stage === "scheduled");
    const checkInCard = !!selected && ((scheduled && now >= (selected.check_in_opens_at ?? selected.scheduled_at - 300_000)) || !!selected.can_enter_late);
    const attendanceCard = scheduled && !checkInCard;
    const hostStartCard = scheduled && checkInCard && !!settings?.can_edit;
    const knockoutStage = selected?.bracket?.find(match => selected.assignment && match.table_code === selected.assignment.table_code)?.stage
        ?? (selected?.bracket?.some(match => match.stage === "final" && match.table_code) ? "final" : "semifinal");
    const tournamentCardTitle = attendanceCard ? t("groups.tournaments.yourResponse")
        : hostStartCard ? t("groups.tournaments.start") : checkInCard ? t(selected?.checked_in ? "groups.tournaments.waitingHost" : "groups.tournaments.checkInTitle") : selected?.stage === "qualification" ? roundLabel
        : selected?.stage === "knockout" ? t(`groups.tournaments.historyStages.${knockoutStage}`)
        : t(`groups.tournaments.${selected?.stage === "draft" ? "partnerDraft" : selected?.stage === "knockout" ? "knockout" : selected?.stage === "completed" ? "completed" : selected?.stage === "interrupted" ? "interrupted" : "tournament"}`);
    const tournamentCardMessage = attendanceCard ? t(selected?.attendance_response ? "groups.tournaments.attendanceResponse" : "groups.tournaments.attendanceChoose", {
        response: selected?.attendance_response ? t(`groups.tournaments.response.${selected.attendance_response}`) : "",
    }) : checkInCard ? selected?.checked_in && !hostStartCard
        ? t("groups.tournaments.waitingHostMessage")
        : t("groups.tournaments.checkedInCount", { count: selected?.checked_in_count ?? 0 })
        : selected?.draft_prompt ? selected.draft_prompt.decision === "ready"
            ? t("table.actionCard.selectedNextMessage", { time: draftTime, name: groupMembers.find(member => member.account_id === selected.draft_prompt?.captain)?.username ?? groupMembers.find(member => member.account_id === selected.draft_prompt?.captain)?.name ?? "" })
            : t("table.actionCard.choosePartnerMessage", { time: draftTime })
        : selected?.assignment ? t(selected.assignment.backup ? "groups.tournaments.cardBackup" : "groups.tournaments.cardAssigned")
        : selected?.stage === "qualification" ? t(selected.is_participant ? selected.round_role === "bye" ? "groups.tournaments.cardBye" : "table.postGame.waitingPlayers" : "groups.tournaments.cardWatch")
        : selected?.stage === "draft" ? t("groups.tournaments.cardDraftWait")
        : selected?.stage === "knockout" ? t("groups.tournaments.cardWatch")
        : selected?.stage === "completed" || selected?.stage === "interrupted" ? t("groups.tournaments.cardResults")
        : selected && selected.scheduled_at > now ? countdown(selected.scheduled_at) : t("groups.tournaments.awaitingAdmin");
    const cardRequest = async (event: string, payload: Record<string, unknown>) => {
        if (cardPending || !selected) return;
        setCardPending(true);
        try { const result = await request<{ tournament: Tournament }>(event, { tournament_id: selected.id, ...payload }); setSelected(result.tournament); }
        catch { setError(t("table.postGame.saveError")); }
        finally { setCardPending(false); }
    };
    const cardAction = (key: string, label: string, Icon: TableAction["Icon"], onClick: () => void, green = false): TableAction =>
        ({ key, label, Icon, onClick, green, tonal: !green, disabled: draftExpired, pending: cardPending });
    const tournamentActions: TableAction[] = attendanceCard ? (["no", "maybe", "yes"] as const).map(response => ({
        key: response, label: t(`groups.tournaments.response.${response}`),
        Icon: response === "yes" ? Check : response === "maybe" ? CircleHelp : X,
        selected: selected?.attendance_response === response,
        tonal: selected?.attendance_response !== response, green: response === "yes" && selected?.attendance_response === response,
        disabled: savingIntent, pending: savingIntent && selected?.attendance_response === response,
        onClick: () => void saveIntent(response),
    })) : checkInCard ? [
        ...(!selected?.checked_in ? [cardAction("check-in", t("groups.tournaments.checkInAction"), Check,
            () => void cardRequest("tournament:check_in", { accepted: true }), true)] : []),
        ...(hostStartCard ? [{ ...cardAction("start", t("groups.tournaments.start"), ArrowRight, () => void start()),
            disabled: !selected || selected.scheduled_at > now || (selected.checked_in_count ?? 0) < 4 || deleting || starting }]
            : selected?.checked_in ? [{ ...cardAction("waiting-host", t("groups.tournaments.waitingHost"), Check, () => {}), disabled: true }] : []),
    ] : selected?.draft_prompt ? selected.draft_prompt.decision === "partner_choice" ? [
        { ...cardAction("choose", t("table.queue.choosePlayer"), UserRoundPlus, () => setDraftChooser(draftOffer)), disabled: draftExpired },
        { ...cardAction("shuffle", t("table.actionCard.random"), Shuffle, () => void cardRequest("tournament:draft", { slot: selected.draft_prompt?.slot, player: "__random__" })), disabled: draftExpired },
    ] : [
        cardAction("decline", t("table.actionCard.no"), X, () => void cardRequest("tournament:draft", { slot: selected.draft_prompt?.slot, accepted: false })),
        cardAction("confirm", t("table.readiness.ready"), Check, () => void cardRequest("tournament:draft", { slot: selected.draft_prompt?.slot, accepted: true }), true),
    ] : selected?.assignment ? [{ ...cardAction("enter", t("groups.tournaments.cardEnter"), ArrowRight, () => {
        setCardPending(true); enterTable(selected.assignment!.table_code, () => setCardPending(false));
    }), tonal: false }] : selected && (!selected.stage || selected.stage === "scheduled") && !selected.readiness_deadline && settings?.can_edit && selected.scheduled_at <= now ? [
        cardAction("start", t("groups.tournaments.start"), Check, () => void start(), true),
    ] : [{ ...cardAction("waiting", selected?.stage === "completed" ? t("groups.tournaments.completed") : selected?.stage === "interrupted" ? t("groups.tournaments.interrupted") : selected?.stage === "qualification" || selected?.stage === "knockout"
        ? t("table.actionCard.watch") : t("table.readiness.ready"),
        selected?.stage === "qualification" || selected?.stage === "knockout" ? Eye : Check, () => {}), disabled: true }];
    const [standingPage, setStandingPage] = useState(1);
    const standings = (selected?.standings ?? []).map(row => ({
        ...row, username: groupMembers.find(member => member.account_id === row.account_id)?.username ?? row.account_id,
    }));
    standings.sort((a, b) => b.games_won - a.games_won
        || (b.point_differential_per_game ?? -Infinity) - (a.point_differential_per_game ?? -Infinity)
        || b.win_percentage - a.win_percentage);
    const standingPages = Math.max(1, Math.ceil(standings.length / LEADERBOARD_PAGE_SIZE));
    const page = Math.min(standingPage, standingPages);
    const usernameFor = (id: string) => {
        const username = groupMembers.find(member => member.account_id === id)?.username;
        return username ? `@${username}` : id;
    };
    const initialLoading = !!tournamentId && !error
        && (!settings || (!isCreating && selected?.id !== tournamentId));
    if (initialLoading && isCreating) return createPortal(<div className="fixed inset-0 z-50"><AppLoadingScreen /></div>, document.body);
    if (initialLoading) return <div role="status" aria-label={t("groups.tournaments.loading")}>
        <div aria-hidden="true" className="motion-safe:animate-pulse">
            <div className="mb-2 h-10 w-56 max-w-full rounded bg-black/10 dark:bg-white/10" />
            <div className="mb-2 h-5 w-44 rounded bg-black/10 dark:bg-white/10" />
            <div className="mb-3 h-6 w-28 rounded bg-black/10 dark:bg-white/10" />
            <div className="mb-5 h-9 w-32 rounded-full bg-black/10 dark:bg-white/10" />
            <div className="h-9 rounded-full bg-black/10 dark:bg-white/10" />
        </div>
    </div>;
    return <>
        {error && !isCreating && <DismissibleNotice onDismiss={() => setError(null)}>{error} <Button inline clear onClick={() => setRefresh(v => v + 1)}>{t("groups.list.retry")}</Button></DismissibleNotice>}
        {isCreating ? <TournamentCreateSheet groupName={groupName} gamePlugin={gamePlugin}
            rules={rules ?? settings?.rules ?? gamePlugin.defaultSettings} onRulesChange={setRules}
            canEdit={!!settings?.can_edit} saving={saving} canSubmit={!!date && !!time}
            error={error} onDismissError={() => setError(null)} onRetry={() => setRefresh(v => v + 1)} onCancel={back} onCreate={create}
            schedulingRows={<>
                    <ListItem titleFontSizeIos="text-[17px]" titleFontSizeMaterial="text-[16px]" title={t("groups.tournaments.date")} after={<span className={`relative flex min-w-0 items-center ${isSpanish ? "pr-11" : ""}`}>
                        {isSpanish && <input aria-label={`${t("groups.tournaments.date")} (dd/mm/yyyy)`}
                            className="w-32 min-w-0 rounded-lg bg-ios-light-surface-2 px-2 py-1 text-right text-inherit dark:bg-ios-dark-surface-2" type="text" inputMode="numeric"
                            placeholder="dd/mm/yyyy" maxLength={10} value={spanishDate} required disabled={saving}
                            aria-invalid={!!spanishDate && !date}
                            onChange={event => {
                                const digits = event.target.value.replace(/\D/g, "").slice(0, 8);
                                const formatted = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join("/");
                                setSpanishDate(formatted); setDate(parseSpanishTournamentDate(formatted));
                            }} />}
                        <input ref={datePicker} aria-label={t("groups.tournaments.date")}
                            aria-hidden={isSpanish || undefined} tabIndex={isSpanish ? -1 : undefined}
                            className={isSpanish ? "pointer-events-none absolute bottom-0 right-0 h-px w-px opacity-0" : "min-w-0 max-w-full rounded-lg bg-ios-light-surface-2 px-2 py-1 text-right text-inherit dark:bg-ios-dark-surface-2"}
                            type="date" value={date} required={!isSpanish} disabled={saving}
                            onChange={event => { setDate(event.target.value); setSpanishDate(formatSpanishTournamentDate(event.target.value)); }} />
                        {isSpanish && <Button type="button" clear rounded inline className="absolute right-0 top-1/2 h-11 w-11 -translate-y-1/2 !px-0"
                            aria-label={t("groups.tournaments.openCalendar")} disabled={saving}
                            onClick={() => datePicker.current?.showPicker()}><CalendarDays size={20} /></Button>}
                    </span>} />
                    <ListItem titleFontSizeIos="text-[17px]" titleFontSizeMaterial="text-[16px]" title={t("groups.tournaments.time")} after={<input aria-label={t("groups.tournaments.time")} aria-describedby={timeZoneId} className="min-w-0 max-w-full rounded-lg bg-ios-light-surface-2 px-2 py-1 text-right text-inherit dark:bg-ios-dark-surface-2" type="time" value={time} required disabled={saving} onChange={event => setTime(event.target.value)} />} />
                    <ListItem titleFontSizeIos="text-[17px]" titleFontSizeMaterial="text-[16px]"
                        title={t("groups.tournaments.timeZone")} after={<span id={timeZoneId} className="break-words text-right text-sm">{zoneLabel}</span>} />
            </>} />
        : tournamentId ? selected?.id === tournamentId ? <>
            <h1 className="mb-1 px-1 text-[34px] font-bold leading-tight">{formatTitleDate(selected.scheduled_at)}</h1>
            <div className="mb-2 flex flex-wrap items-center gap-2 px-1 text-sm text-black/55 dark:text-white/55">
                <span>{t("groups.tournaments.tournament")}</span>
                <TableIdentityBadge groupName={groupName} compact />
            </div>
            <p className="mb-3 px-1 text-black/55 dark:text-white/55">{formatTime(selected.scheduled_at)}</p>
            <div className="mb-5">
                <TableActionCard title={tournamentCardTitle} message={tournamentCardMessage} actions={tournamentActions} pending={cardPending || starting || savingIntent} />
            </div>
            {!!selected.tables?.length && <section className="mb-5" aria-label={t("navigation.tables")}>
                <h2 className="mb-2 px-1 text-xl font-semibold">{t("navigation.tables")}</h2>
                <TableCards horizontal tables={[...selected.tables].reverse().map(table => ({ ...table, group_id: groupId }))} getKey={table => table.instance_id}
                    isClosing={() => false} onClosed={() => {}} onEnter={table => enterTable(table.table_code)}
                    showCreate={false} creating={false} onCreate={() => {}} createLabel="" />
            </section>}
            {!!selected.bracket?.length && <section className="mb-5">
                <h2 className="mb-2 px-1 text-xl font-semibold">{t("groups.tournaments.playoffs")}</h2>
                <div className="grid gap-3">
                    {(["final", "semifinal"] as const).flatMap(stage =>
                        selected.bracket!.filter(match => match.stage === stage).map((match, index) => {
                            const tableCode = match.table_code;
                            const matchup = <div className="grid grid-cols-[minmax(0,1fr)_1.25rem_5rem_1.25rem_minmax(0,1fr)] items-center gap-x-1 sm:grid-cols-[minmax(0,1fr)_1.5rem_6rem_1.5rem_minmax(0,1fr)] sm:gap-x-1.5 text-center">
                                {[0, 1].map(side => {
                                    const pair = match.pairs[side];
                                    const wins = match.scores?.[side];
                                    const otherWins = match.scores?.[1 - side];
                                    const lost = otherWins === 2 && wins !== 2;
                                    const finishedFinal = stage === "final" && match.scores?.includes(2);
                                    const medal = finishedFinal && (lost ? "🥈" : "🥇");
                                    return <Fragment key={side}>
                                        <div className={`flex min-w-0 items-center gap-1 row-start-1 ${side === 0 ? "col-start-1 text-left" : "col-start-5 flex-row-reverse text-right"}`}>
                                            {medal && <span role="img" className="shrink-0"
                                                aria-label={t(lost ? "groups.tournaments.runnersUp" : "groups.tournaments.champions")}>{medal}</span>}
                                            <div className="min-w-0 flex-1">
                                                {pair ? pair.map(id => <div key={id} className="truncate text-xs leading-tight sm:text-sm" title={usernameFor(id)}>{usernameFor(id)}</div>)
                                                    : <span className="text-xs">{t("groups.tournaments.semifinalWinner", { number: side + 1 })}</span>}
                                            </div>
                                        </div>
                                        <div className={`row-start-1 ${side === 0 ? "col-start-2" : "col-start-4"}`}>
                                            {wins != null && <div aria-label={t("groups.tournaments.seriesWins", { wins })}
                                                className={`text-3xl font-semibold leading-none tabular-nums sm:text-4xl ${lost ? "text-black/50 dark:text-white/50" : ""}`}>
                                                {wins}
                                            </div>}
                                        </div>
                                    </Fragment>;
                                })}
                                <div className="col-start-3 row-start-1">
                                    <div className="text-sm font-semibold">{t(`groups.tournaments.historyStages.${stage}`)}</div>
                                    <div className="text-xs tabular-nums text-black/55 dark:text-white/55">
                                        {match.scores?.includes(2) ? t("groups.tournaments.completed")
                                            : match.live_score ? t("groups.tournaments.liveGameScore", { score: match.live_score.join("–") })
                                            : null}
                                    </div>
                                </div>
                            </div>;
                            return <Card key={`${stage}-${index}`} outline className="!m-0" contentWrap={false}>
                                {tableCode ? <button type="button" className="block w-full p-3" onClick={() => enterTable(tableCode)}>
                                    {matchup}
                                </button> : <div className="p-3">{matchup}</div>}
                            </Card>;
                        })
                    )}
                </div>
            </section>}
            {!scheduled && <>
            <h2 className="mb-2 px-1 text-xl font-semibold">{t("groups.tournaments.results")}</h2>
            <GroupActivityTabs view={activityView} onChange={setActivityView} />
            {activityView === "history" && <div className="mb-5">
                {historyError && <p role="alert" className="mb-3 px-1 text-sm text-black/55 dark:text-white/55">
                    {t("groups.stats.loadError")} <Button inline clear onClick={() => setRefresh(value => value + 1)}>{t("groups.list.retry")}</Button>
                </p>}
                <GroupHistoryPreview tournament showRatings={false} data={historyPages[historyKey]} loading={historyLoading} onPageChange={setHistoryPage} />
            </div>}
            {activityView === "standings" && standings.length > 0 && <section className="mb-5" aria-label={t("leaderboard.title")}>
                <LeaderboardContent embedded minimumGames={0} sort="games_won" metric="pointDifferentialPerGame" page={page}
                    totalPages={standingPages} hasMore={page < standingPages}
                    entries={standings.slice((page - 1) * LEADERBOARD_PAGE_SIZE, page * LEADERBOARD_PAGE_SIZE)}
                    onPrevious={() => setStandingPage(page - 1)} onNext={() => setStandingPage(page + 1)} />
            </section>}
            </>}
            {draftChooser === draftOffer && draftOffer && selected.draft_prompt?.decision === "partner_choice" && <PostGameDialog
                selfId="self" showRandomChoice={false} onCloseChooser={() => setDraftChooser(null)} promptContext={t("groups.tournaments.partnerDraft")}
                memberNames={Object.fromEntries(groupMembers.map(member => [member.account_id, member.username ? `@${member.username}` : member.name]))}
                transition={{ id: String(selected.draft_prompt.deadline), phase: "partner_selection", seating_blocked: true,
                    previous_seats: [], previous_teams: [], winners: [], proposed_seats: [],
                    selection_candidates: selected.draft_prompt.candidates,
                    players: { self: { decision: selected.draft_prompt.decision, deadline: selected.draft_prompt.deadline / 1000, team_preference: null } } }}
                onRespond={(_, response, done) => {
                    request<{ tournament: Tournament }>("tournament:draft", {
                        tournament_id: selected.id, slot: selected.draft_prompt?.slot,
                        player: "selected_player" in response ? response.selected_player : undefined,
                        accepted: "keep_playing" in response && response.keep_playing,
                    }).then(result => { setSelected(result.tournament); setDraftChooser(null); done(true); }, () => done(false));
                }} />}
            {scheduled && <>
                <div className="flex justify-center">
                    <InviteButton onInvite={handleInvite} inviteCopied={inviteCopied} />
                </div>
                <TableInviteDialog shareText={inviteText} fallbackInviteUrl={fallbackInviteUrl} onCloseInviteFallback={closeInviteFallback} />
            </>}
                <section aria-label={t("groups.tournaments.attendance")}>
                    {attendancePeople.length > 0 ? <LobbyRoster groupId={groupId} people={attendancePeople} flush showSeatLocation={false}
                        title={t("groups.tournaments.attendance")} className="[&>h2]:!px-1 [&>p]:!px-1 [&>.k-list]:!mx-0"
                        subtitle={t("groups.tournaments.attendanceSummary", {
                            yes: selected.attendance_intent_count ?? 0,
                            maybe: selected.attendance_maybe_count ?? 0,
                            no: roster.filter(person => person.response === "no").length,
                        })} />
                        : <p className="px-1 text-sm text-black/55 dark:text-white/55">{t("groups.tournaments.noResponses")}</p>}
                </section>
            {canDelete && <div className="mt-4 px-1">
                <Button type="button" inline clear className="!text-red-600 dark:!text-red-400"
                    disabled={starting || deleting} onClick={() => setDeleteTarget(selected.id)}>
                    {t("groups.tournaments.delete")}
                </Button>
            </div>}
            <Dialog opened={canDelete && deleteTarget === selected.id} title={t("groups.tournaments.delete")}
                content={t("groups.tournaments.deleteConfirm")}
                buttons={<>
                    <DialogButton disabled={deleting} onClick={() => setDeleteTarget(null)}>
                        {t("groups.tournaments.cancel")}
                    </DialogButton>
                    <DialogButton disabled={deleting} className="!text-red-600 dark:!text-red-400"
                        onClick={deleteTournament}>{t("groups.tournaments.deleteShort")}</DialogButton>
                </>} />
        </> : null : <section>
            <div className="mb-3 flex items-center justify-between gap-3 px-1">
                <h2 className="text-[22px] font-bold">{t("groups.tournaments.upcoming")}</h2>
                <div className="h-11 w-11 shrink-0">
                    {(!settings || settings.can_edit) && <Button rounded inline aria-label={t("groups.tournaments.create")}
                        disabled={!settings || !settings.can_edit || tournaments === null}
                        className="h-11 w-11 !px-0" onClick={() => navigate(`${groupUrl}/tournaments/new`)}><Plus size={22} /></Button>}
                </div>
            </div>
            {tournaments === null ? !error && <Glass highlight={false} colors={{ shadowIos: glassWithoutLightInsetShadow }} className="overflow-hidden rounded-[28px]">
                    <div role="status" aria-label={t("groups.tournaments.loading")} className="px-5 py-5 sm:px-6">
                        <div aria-hidden="true" className="motion-safe:animate-pulse">
                            <div className="h-7 w-44 rounded bg-black/10 dark:bg-white/10" />
                            <div className="mt-1 h-5 w-36 rounded bg-black/10 dark:bg-white/10" />
                            <div className="mt-1 h-5 w-28 rounded bg-black/10 dark:bg-white/10" />
                        </div>
                    </div>
                </Glass>
                : <>
                    {([false, true] as const).map(completedSection => {
                        const items = tournaments.filter(item => (item.stage === "completed") === completedSection);
                        if (completedSection && !items.length) return null;
                        if (completedSection) items.sort((a, b) => b.scheduled_at - a.scheduled_at);
                        return <div key={String(completedSection)} className={completedSection ? "mt-6" : undefined}>
                            {completedSection && <h2 className="mb-3 px-1 text-[22px] font-bold">{t("groups.tournaments.completedList")}</h2>}
                            {items.length ? <Glass highlight={false} colors={{ shadowIos: glassWithoutLightInsetShadow }} className="overflow-hidden rounded-[28px]">
                                <ul className="divide-y divide-black/10 dark:divide-white/10">
                                    {items.map(item => {
                                        const completed = item.stage === "completed";
                                        const status = completed ? t("groups.tournaments.completed") : countdown(item.scheduled_at);
                                        const winners = (item.champions ?? []).map(usernameFor)
                                            .sort((a, b) => a.localeCompare(b, i18n.language, { sensitivity: "base" })).join(", ");
                                        const detail = completed ? winners : t("groups.tournaments.attendanceListSummary", {
                                            yes: item.attendance_intent_count ?? 0, maybe: item.attendance_maybe_count ?? 0,
                                        });
                                        return <li key={item.id}>
                                        <Link to={`${groupUrl}/tournaments/${encodeURIComponent(item.id)}`}
                                            aria-label={`${t("groups.tournaments.open", { date: formatDate(item.scheduled_at) })}, ${formatTime(item.scheduled_at)}, ${status}, ${detail}`}
                                            className="block px-5 py-5 text-inherit no-underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-black dark:focus-visible:outline-white active:opacity-70 sm:px-6">
                                            <h3 className="text-xl font-semibold text-black dark:text-white">
                                                {formatTitleDate(item.scheduled_at)}
                                            </h3>
                                            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-black/55 dark:text-white/55">
                                                <span>{formatTime(item.scheduled_at)}</span>
                                                <span aria-hidden="true">|</span>
                                                <span className="tabular-nums">{status}</span>
                                            </p>
                                            <p className="mt-1 text-sm tabular-nums text-black/55 dark:text-white/55">
                                                {completed && <span aria-hidden="true" className="mr-1">🥇</span>}{detail}
                                            </p>
                                        </Link>
                                    </li>;
                                    })}
                                </ul>
                </Glass> : !error && <p className="px-1 text-black/55 dark:text-white/55">{t("groups.tournaments.empty")}</p>}
                        </div>;
                    })}
                </>}
        </section>}
    </>;
}
