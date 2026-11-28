import { useCallback, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Shuffle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { buildSeatInitialLabels } from "game-table/utils/playerInitialLabels";
import { getRelativeSeatOffset } from "game-table/utils/seatLayoutUtils";

type TableState = "open" | "in_game" | "game_blocked";

type SeatView = {
    name: string | null;
    ready: boolean;
    seatingOrder?: number | null;
    selectionMethod?: "manual" | "random" | null;
};

type SeatPermissions = {
    canClaimSeat: boolean;
    canUnassignSeat: boolean;
    canInteract: boolean;
};

function getSeatPermissions({
    claimed,
    isSelf,
    hasASeat,
    isHost,
    tableState,
    seatingBlocked = false,
    allowUnseatedManagement = false,
}: {
    claimed: boolean;
    isSelf: boolean;
    hasASeat: boolean;
    isHost: boolean;
    tableState: TableState;
    seatingBlocked?: boolean;
    allowUnseatedManagement?: boolean;
}): SeatPermissions {
    const canClaimSeat =
        !seatingBlocked &&
        !claimed &&
        !hasASeat &&
        (tableState === "open" || tableState === "game_blocked");

    const canUnassignSeat =
        !seatingBlocked && claimed && (isSelf || (isHost && (hasASeat || allowUnseatedManagement)));

    return {
        canClaimSeat,
        canUnassignSeat,
        canInteract: canClaimSeat || canUnassignSeat,
    };
}

type Props = {
    seats: SeatView[];
    seatCount: number;
    initialLabels?: (string | null)[];
    playerIndex: number | null;
    isHost: boolean;
    tableState: TableState;
    onAssignSeat: (index: number, selectionMethod?: "manual" | "random") => void;
    onUnassignSeat: (index: number) => void;
    footerAction?: ReactNode;
    sizeToContent?: boolean;
    lockedSeatIndex?: number;
    allowedSeatIndices?: number[];
    showSeatActions?: boolean;
    showRandomSeatAction?: boolean;
    seatingBlocked?: boolean;
    readinessActive?: boolean;
    allowUnseatedManagement?: boolean;
};

export function availableSeats({
    seats, seatCount, playerIndex, isHost, tableState, seatingBlocked = false,
    allowUnseatedManagement = false, lockedSeatIndex, allowedSeatIndices,
}: Pick<Props, "seats" | "seatCount" | "playerIndex" | "isHost" | "tableState"
    | "seatingBlocked" | "allowUnseatedManagement" | "lockedSeatIndex" | "allowedSeatIndices">) {
    return seats.slice(0, seatCount).flatMap((seat, index) => {
        const { canClaimSeat } = getSeatPermissions({
            claimed: !!seat.name, isSelf: playerIndex === index, hasASeat: playerIndex !== null,
            isHost, tableState, seatingBlocked, allowUnseatedManagement,
        });
        const allowed = (lockedSeatIndex === undefined || lockedSeatIndex === index)
            && (allowedSeatIndices === undefined || allowedSeatIndices.includes(index));
        return canClaimSeat && allowed ? [index] : [];
    });
}

export default function SeatsPanel({
    seats,
    seatCount,
    initialLabels,
    playerIndex,
    isHost,
    tableState,
    onAssignSeat,
    onUnassignSeat,
    footerAction,
    sizeToContent = false,
    lockedSeatIndex,
    allowedSeatIndices,
    showRandomSeatAction = true,
    readinessActive = false,
    showSeatActions = false,
    seatingBlocked = false,
    allowUnseatedManagement = false,
}: Props) {
    const { t } = useTranslation();
    const seatLabelRefs = useRef<(HTMLSpanElement | null)[]>([]);
    const labelKey = JSON.stringify([initialLabels, seats.map(seat =>
        [seat.name, seat.selectionMethod, seat.seatingOrder]), seatCount]);
    useLayoutEffect(() => {
        const fitLabels = () => {
            for (const label of seatLabelRefs.current) {
                const seat = label?.parentElement;
                if (!label || !seat) continue;
                label.style.fontSize = "30cqw";
                const available = seat.clientWidth * 0.78;
                const naturalWidth = label.scrollWidth;
                if (naturalWidth > available && available > 0) {
                    const fontSize = parseFloat(getComputedStyle(label).fontSize);
                    label.style.fontSize = `${fontSize * available / naturalWidth}px`;
                }
            }
        };
        fitLabels();
        const observer = new ResizeObserver(fitLabels);
        for (const label of seatLabelRefs.current) {
            if (label?.parentElement) observer.observe(label.parentElement);
        }
        return () => observer.disconnect();
    }, [labelKey]);
    const ownSeatRef = useRef<HTMLButtonElement>(null);
    const surfaceRef = useRef<HTMLDivElement>(null);
    const measureVisibleSeat = useCallback(() => {
        const seat = ownSeatRef.current;
        const surface = surfaceRef.current;
        if (!seat || !surface) return;
        const bounds = seat.getBoundingClientRect();
        const table = surface.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        const shadows = getComputedStyle(seat).boxShadow.split(/,(?![^()]*\))/);
        const insetShadow = shadows.find(shadow => shadow.includes("inset"));
        const shadowLengths = insetShadow?.match(/-?[\d.]+px/g)?.map(parseFloat);
        const rim = Math.max(0, shadowLengths?.[3] ?? 0);
        const radius = Math.min(bounds.width, bounds.height) / 2 - rim;
        if (radius <= 0) return;
        const centerX = bounds.left + bounds.width / 2;
        const centerY = bounds.top + bounds.height / 2;
        const dx = centerX - (table.left + table.width / 2);
        const dy = centerY - (table.top + table.height / 2);
        const horizontal = Math.abs(dx) > Math.abs(dy);
        const outward = Math.sign(horizontal ? dx : dy) || 1;
        const tableEdge = horizontal
            ? outward > 0 ? table.right : table.left
            : outward > 0 ? table.bottom : table.top;
        const center = horizontal ? centerX : centerY;
        const cut = Math.max(-radius, Math.min(radius, outward * (tableEdge - center)));
        const chord = Math.sqrt(Math.max(0, radius * radius - cut * cut));
        const area = radius * radius * Math.acos(cut / radius) - cut * chord;
        if (area <= 0) return;
        // Centroid of the circular segment that remains outside the table.
        const distance = 2 * chord ** 3 / (3 * area);
        const targetX = horizontal ? centerX + outward * distance : centerX;
        const targetY = horizontal ? centerY : centerY + outward * distance;
        const x = (targetX - bounds.left) / bounds.width * 100;
        const y = (targetY - bounds.top) / bounds.height * 100;
        seat.style.setProperty("--unseat-center-x", `${x}%`);
        seat.style.setProperty("--unseat-center-y", `${y}%`);
    }, []);
    useLayoutEffect(() => {
        measureVisibleSeat();
        const observer = new ResizeObserver(measureVisibleSeat);
        if (ownSeatRef.current) observer.observe(ownSeatRef.current);
        if (surfaceRef.current) observer.observe(surfaceRef.current);
        return () => observer.disconnect();
    }, [measureVisibleSeat, playerIndex, seatCount]);

    const hasASeat = playerIndex !== null;
    const isAllowedSeat = (index: number) =>
        (lockedSeatIndex === undefined || lockedSeatIndex === index)
        && (allowedSeatIndices === undefined || allowedSeatIndices.includes(index));
    const availableSeatIndices = availableSeats({
        seats, seatCount, playerIndex, isHost, tableState, seatingBlocked,
        allowUnseatedManagement, lockedSeatIndex, allowedSeatIndices,
    });
    const canPickSeat = availableSeatIndices.length > (allowedSeatIndices === undefined ? 1 : 0);
    const seatButtonBaseClass =
        "group absolute z-0 h-[30%] w-[30%] touch-pan-y rounded-full ring-1 transition-[opacity,filter,transform,box-shadow] duration-300 ease-[cubic-bezier(0.2,0,0,1)] [container-type:size]";
    const emptySeatClass =
        "bg-gray-300 ring-black/30 shadow-none dark:bg-gray-300 dark:ring-white/25 dark:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.45),0_0_0_1px_rgba(255,255,255,0.36)]";
    const unavailableSeatClass =
        "bg-gray-400 ring-black/25 shadow-none dark:bg-gray-400 dark:ring-white/15 dark:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.36),0_0_0_1px_rgba(255,255,255,0.18)]";
    const ownSeatClass =
        "bg-white ring-[#A97142] shadow-[inset_0_0_0_2px_rgba(169,113,66,0.85),0_2px_8px_rgba(0,0,0,0.12)] dark:bg-white dark:ring-[#A97142] dark:shadow-[inset_0_0_0_2px_rgba(169,113,66,0.85),0_2px_8px_rgba(0,0,0,0.28)]";
    const readySeatClass =
        "bg-white ring-green-600 shadow-[inset_0_0_0_2px_rgba(22,163,74,0.85),0_2px_8px_rgba(0,0,0,0.12)] dark:bg-white dark:ring-green-600 dark:shadow-[inset_0_0_0_2px_rgba(22,163,74,0.85),0_2px_8px_rgba(0,0,0,0.28)]";
    const occupiedSeatClass =
        "bg-gray-100 ring-black/20 shadow-none dark:bg-gray-100 dark:ring-white/20 dark:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.28),0_0_0_1px_rgba(255,255,255,0.2)]";
    const seatInitialLabels = buildSeatInitialLabels(seats.slice(0, seatCount));
    const seatPositions = [
        {
            label: t("table.seat.bottom"),
            circleClass: "bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2",
            initialsStyle: {
                transform: "translate(-50%, calc(-50% + 0.5em))",
            },
        },
        {
            label: t("table.seat.right"),
            circleClass: "right-0 top-1/2 translate-x-1/2 -translate-y-1/2",
            initialsStyle: {
                transform: "translate(calc(-50% + 0.5em), -50%) rotate(90deg)",
            },
        },
        {
            label: t("table.seat.top"),
            circleClass: "left-1/2 top-0 -translate-x-1/2 -translate-y-1/2",
            initialsStyle: {
                transform: "translate(-50%, calc(-50% - 0.5em))",
            },
        },
        {
            label: t("table.seat.left"),
            circleClass: "left-0 top-1/2 -translate-x-1/2 -translate-y-1/2",
            initialsStyle: {
                transform: "translate(calc(-50% - 0.5em), -50%) rotate(-90deg)",
            },
        },
    ] satisfies {
        label: string;
        circleClass: string;
        initialsStyle: CSSProperties;
    }[];

    return (
        <section className={sizeToContent ? "flex flex-col gap-4" : "flex h-full flex-col justify-between"}>
            <div className={sizeToContent
                ? "flex items-center p-[14%] sm:p-[15%]"
                : "flex flex-1 items-center py-8"}>
                <div className="flex w-full justify-center">
                    <div className={`relative aspect-square ${sizeToContent ? "w-full" : "w-[70%] sm:w-1/2"}`}>
                        {seatPositions.map((_, index) => {
                            const positionOffset = getRelativeSeatOffset(
                                seatCount,
                                0,
                                index
                            ) ?? index;
                            const {
                                label,
                                circleClass,
                                initialsStyle,
                            } = seatPositions[positionOffset];
                            const seat = seats[index];
                            const visible = index < seatCount;
                            const claimed = !!seat?.name;
                            const isSelf = playerIndex === index;
                            const permissions = getSeatPermissions({
                                claimed,
                                isSelf,
                                hasASeat,
                                isHost,
                                tableState,
                                seatingBlocked,
                                allowUnseatedManagement,
                            });
                            const canInteract = permissions.canInteract
                                && (allowedSeatIndices === undefined || !claimed || isSelf)
                                && (claimed || isAllowedSeat(index));
                            const initials = initialLabels?.[index] ?? seatInitialLabels[index]?.label ?? "";
                            const isUnavailableEmptySeat = !claimed && (hasASeat
                                || !isAllowedSeat(index));
                            const seatStateClass = readinessActive && claimed && seat.ready
                                ? readySeatClass
                                : isSelf
                                ? ownSeatClass
                                : claimed
                                    ? occupiedSeatClass
                                    : isUnavailableEmptySeat
                                        ? unavailableSeatClass
                                        : emptySeatClass;
                            const initialsClass = isSelf
                                ? "text-black"
                                : claimed
                                    ? "text-black/55 dark:text-black/70"
                                    : "text-black";
                            const interactionClass = canInteract
                                ? `cursor-default [@media(hover:hover)_and_(pointer:fine)]:cursor-pointer ${isSelf && showSeatActions ? "" : "[@media(hover:hover)_and_(pointer:fine)]:hover:scale-105 active:scale-95"} [@media(hover:hover)_and_(pointer:fine)]:hover:ring-black/40 [@media(hover:hover)_and_(pointer:fine)]:dark:hover:ring-white/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#A97142]`
                                : "cursor-default";
                            const showRemoveCue = claimed && canInteract;
                            const showOwnUnseat = isSelf && canInteract && showSeatActions;

                            return (
                                <button
                                    key={index}
                                    ref={isSelf ? ownSeatRef : undefined}
                                    data-position={positionOffset}
                                    onPointerEnter={isSelf ? measureVisibleSeat : undefined}
                                    onFocus={isSelf ? measureVisibleSeat : undefined}
                                    onTransitionEnd={isSelf ? event => {
                                        if (event.target === event.currentTarget) measureVisibleSeat();
                                    } : undefined}
                                    type="button"
                                    aria-label={seat?.selectionMethod === "random" ? `${label}, ${t("table.seat.randomlyAssigned")}` : seat?.seatingOrder != null ? `${label}, ${t("table.seat.seatingOrder", { order: seat.seatingOrder })}` : label}
                                    aria-description={readinessActive && claimed
                                        ? t(seat.ready ? "table.readiness.ready" : "table.readiness.pending") : undefined}
                                    aria-pressed={isSelf}
                                    aria-hidden={!visible}
                                    aria-disabled={!canInteract}
                                    tabIndex={visible && canInteract ? 0 : -1}
                                    className={`${seatButtonBaseClass} ${seatStateClass} ${circleClass} ${visible ? "opacity-100 blur-0" : "pointer-events-none opacity-0 blur-sm"} ${interactionClass}`}
                                    onClick={() => {
                                        if (!visible || !canInteract) return;
                                        if (claimed) {
                                            onUnassignSeat(index);
                                        } else {
                                            onAssignSeat(index, "manual");
                                        }
                                    }}
                                >
                                    {showOwnUnseat && <span aria-hidden="true"
                                        className="pointer-events-auto absolute -inset-5 cursor-inherit rounded-full" />}
                                    {initials && (
                                        <span
                                            ref={element => { seatLabelRefs.current[index] = element; }}
                                            className={`pointer-events-none absolute left-1/2 top-1/2 inline-block w-max whitespace-nowrap text-[30cqw] font-normal leading-none ${initialsClass} ${showOwnUnseat ? "transition-[opacity,filter] duration-200 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-25 [@media(hover:hover)_and_(pointer:fine)]:group-hover:blur-sm group-focus-visible:opacity-25 group-focus-visible:blur-sm motion-reduce:transition-none" : ""}`}
                                            style={initialsStyle}
                                        >
                                            {initials}
                                            {seat?.selectionMethod === "random" ? (
                                                <Shuffle aria-hidden="true" className="inline-block h-[0.4em] w-[0.4em] align-super" strokeWidth={2} />
                                            ) : seat?.seatingOrder != null ? (
                                                <span aria-hidden="true">{["", "¹", "²", "³", "⁴"][seat.seatingOrder]}</span>
                                            ) : null}
                                        </span>
                                    )}
                                    {showOwnUnseat && (
                                        <X aria-hidden="true" size={14} strokeWidth={2}
                                            className={`pointer-events-auto absolute z-10 -translate-x-1/2 -translate-y-1/2 cursor-inherit text-black/55 transition-[left,top,color] duration-200 [@media(hover:hover)_and_(pointer:fine)]:group-hover:left-[var(--unseat-center-x)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:top-[var(--unseat-center-y)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-black/70 group-focus-visible:left-[var(--unseat-center-x)] group-focus-visible:top-[var(--unseat-center-y)] group-focus-visible:text-black/70 dark:text-white/65 [@media(hover:hover)_and_(pointer:fine)]:dark:group-hover:text-black/70 dark:group-focus-visible:text-black/70 motion-reduce:transition-none ${[
                                                "left-1/2 top-[calc(100%+0.75rem)]",
                                                "left-[calc(100%+0.75rem)] top-1/2",
                                                "left-1/2 top-[-0.75rem]",
                                                "left-[-0.75rem] top-1/2",
                                            ][positionOffset]}`} />
                                    )}
                                    {showRemoveCue && (
                                        <span
                                            aria-hidden="true"
                                            className="pointer-events-none absolute inset-0 rounded-full bg-black/10 opacity-0 transition-opacity duration-150 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 group-focus-visible:opacity-100 dark:bg-gray-500/20"
                                        />
                                    )}
                                </button>
                            );
                        })}
                        <div ref={surfaceRef} className="relative z-10 flex h-full w-full items-center justify-center rounded-2xl bg-[#A97142]">
                            <div className="h-[88%] w-[88%] rounded-2xl bg-white shadow-[0_0_25px_0_rgba(0,0,0,0.2)] dark:bg-gray-300" />
                        </div>
                    </div>
                </div>
            </div>

            {(footerAction || (showRandomSeatAction && !hasASeat && showSeatActions && !seatingBlocked && tableState === "open")) && <div className="flex items-center justify-between gap-3">
                {showRandomSeatAction && !hasASeat && showSeatActions && !seatingBlocked && tableState === "open" && (
                    <button
                        type="button"
                        className="inline-flex h-11 shrink-0 items-center justify-center rounded-full bg-black/5 px-4 text-sm font-semibold text-black/65 transition-colors enabled:cursor-pointer enabled:hover:bg-black/10 enabled:active:bg-black/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500 disabled:cursor-default disabled:opacity-40 dark:bg-white/10 dark:text-white/70 dark:enabled:hover:bg-white/15 dark:enabled:active:bg-white/20"
                        disabled={!canPickSeat}
                        onClick={() => {
                            if (canPickSeat) onAssignSeat(availableSeatIndices[0], "random");
                        }}
                    >
                        {t("table.seat.pickForMe")}
                    </button>
                )}
                <div className="ml-auto">{footerAction}</div>
            </div>}
        </section>
    );
}
