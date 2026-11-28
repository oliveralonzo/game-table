import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTable } from "game-table/context/TableState";
import { useTableSocket } from "game-table/context/TableSocket";
import TableActionCard from "game-table/components/TableActionCard";
import { encodeTableCodePath } from "game-table/utils/tableRoute";

export default function TournamentTableProgress() {
    const { state } = useTable();
    const { leaveTable, joinTable } = useTableSocket();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [now, setNow] = useState(Date.now);
    const [pending, setPending] = useState(false);
    const pendingRef = useRef(false);
    useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 250); return () => window.clearInterval(timer); }, []);
    const table = state.tableView;
    const progress = table?.tournament_progress;
    const member = table?.members[state.selfMemberId ?? ""];
    if (!progress) return null;
    const next = member?.account_id ? progress.assignments[member.account_id] : undefined;
    const seconds = Math.max(0, Math.ceil((progress.closes_at - now) / 1000));
    const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const title = progress.stage === "qualification" ? t("groups.tournaments.roundOne", { round: progress.round })
        : progress.stage === "draft" ? t("groups.tournaments.partnerDraft")
        : progress.stage === "knockout" ? t(`groups.tournaments.historyStages.${progress.knockout_stage}`)
        : t("groups.tournaments.completed");
    const enter = () => {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setPending(true);
        const failed = (message: string) => { pendingRef.current = false; setPending(false); alert(message); };
        leaveTable(failed, () => {
            navigate(progress.tournament_url, { replace: true });
            if (next && member) joinTable(next, member.name, message => {
                failed(message); navigate(progress.tournament_url, { replace: true });
            }, code => navigate(encodeTableCodePath(code), { replace: true, state: { returnToTournament: progress.tournament_url } }));
        });
    };
    return <TableActionCard title={title}
        message={t(next ? "table.actionCard.nextTableMessage" : "table.actionCard.returnTournamentMessage", { time })}
        pending={pending} actions={[{ key: "continue", Icon: ArrowRight, label: t(next ? "groups.tournaments.cardEnter" : "table.actionCard.returnTournament"),
            tonal: false, green: false, disabled: seconds === 0, pending, onClick: enter }]} />;
}
