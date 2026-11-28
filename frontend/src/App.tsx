import { useGroupPresence } from "game-table/hooks/useGroupPresence";
import { SavedTablesProvider } from "game-table/context/SavedTablesContext";
import { GroupsCacheProvider, useGroupsCache } from "game-table/context/GroupsCacheContext";
import { BrowserRouter, Routes, Route, useNavigate, useParams, useLocation } from "react-router-dom";
import { useState, useEffect, useRef } from "react";
import { TableProvider, useTable } from "game-table/context/TableState";
import { TableSocketProvider, useTableSocket } from "game-table/context/TableSocket";
import JoinScreen from "game-table/pages/JoinScreen";
import TableScreen from "game-table/pages/TableScreen";
import AppLoadingScreen from "game-table/components/AppLoadingScreen";
import { SessionProvider } from "./context/SessionContext";
import { useSystemDarkClass } from "game-table/hooks/useSystemDarkClass";
import { useRestoreViewportAfterInputBlur } from "game-table/hooks/useRestoreViewportAfterInputBlur";
import { normalizeTableCode } from "game-table/utils/tableRoute";
import type { FrontendGamePlugin } from "game-table/gamePlugin";
import { BrandingProvider } from "game-table/context/BrandingContext";
import { registerGameTranslations } from "game-table/i18n";
import type { PropsWithChildren } from "react";

function PassthroughProvider({ children }: PropsWithChildren) {
  return <>{children}</>;
}

function repairMalformedLocationPath() {
  if (typeof window === "undefined") return;

  try {
    decodeURI(window.location.pathname);
  } catch {
    window.history.replaceState(null, "", "/");
  }
}

repairMalformedLocationPath();

function AppContent({ gamePlugin }: { gamePlugin: FrontendGamePlugin }) {
  const { state } = useTable();
  const { code, groupPublicId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const visitingGameActivity = Boolean(
    groupPublicId && location.pathname.endsWith("/activity")
    && state.tableView?.group_public_id === groupPublicId
    && typeof location.state?.returnToGame === "string"
    && /^\/[^/]+$/.test(location.state.returnToGame)
    && normalizeTableCode(location.state.returnToGame.slice(1)) === state.tableView?.table_code
  );
  const inviteToken = new URLSearchParams(location.search).get("i");
  const invalidInvitation = inviteToken !== null && !!state.tableView
    && state.tableView.table_code === normalizeTableCode(code)
    && state.tableView.invite_token !== inviteToken;
  const { groups } = useGroupsCache();
  const routeGroupId = groups?.find(group => group.public_id === groupPublicId)?.id ?? null;
  useGroupPresence(gamePlugin.features.accounts
    ? (code ? (state.tableView?.table_code === normalizeTableCode(code) && state.selfMemberId
        ? (state.tableView.group_member_ids?.includes(state.selfMemberId)
          ? state.tableView.group_id ?? null : null)
        : undefined)
      : groupPublicId && groups === null ? undefined : routeGroupId)
    : null);
  const {
    isSessionReady,
    leaveTable,
    resolveTableRouteEntry,
  } = useTableSocket();
  const [view, setView] = useState<"lobby" | "game">("lobby");
  const [routeMembershipStatus, setRouteMembershipStatus] = useState<
    "idle" | "checking" | "member" | "guest"
  >("idle");
  const leavingForRouteRef = useRef<string | null>(null);
  const rootLeaveTimeoutRef = useRef<number | null>(null);
  const gameTransitionRef = useRef<{
    tableCode: string | null;
    gameId: string | null;
    initialized: boolean;
  }>({
    tableCode: null,
    gameId: null,
    initialized: false,
  });
  const socketActionsRef = useRef({
    leaveTable,
    resolveTableRouteEntry,
  });

  const gameId = state.tableView?.active_game_id ?? null;
  const tableCode = state.tableView?.table_code ?? null;
  const previousTableReturnUrl = useRef("/");
  if (state.tableView) {
    const groupId = state.tableView.group_id;
    previousTableReturnUrl.current = groupId
      ? (state.selfMemberId && state.tableView.group_member_ids?.includes(state.selfMemberId) && state.tableView.group_public_id
        ? `/g/${encodeURIComponent(state.tableView.group_public_id!)}` : "/")
      : "/";
  }
  const routeTableCode = code ? normalizeTableCode(code) : null;
  const selfMemberId = state.selfMemberId;
  const seats = state.tableView?.seats ?? [];
  const mySeatRaw = selfMemberId
    ? seats.findIndex((memberId) => memberId === selfMemberId)
    : -1;
  const mySeat = mySeatRaw >= 0 ? mySeatRaw : null;

  useEffect(() => {
    socketActionsRef.current = {
      leaveTable,
      resolveTableRouteEntry,
    };
  }, [leaveTable, resolveTableRouteEntry]);

  useEffect(() => {
    const previous = gameTransitionRef.current;

    if (!previous.initialized || previous.tableCode !== tableCode) {
      gameTransitionRef.current = {
        tableCode,
        gameId,
        initialized: true,
      };

      if (!gameId) {
        setView("lobby");
      }

      return;
    }

    if (!previous.gameId && gameId) {
      setView("game");
    } else if (!gameId) {
      setView("lobby");
    }

    gameTransitionRef.current = {
      tableCode,
      gameId,
      initialized: true,
    };
  }, [gameId, tableCode]);

  useEffect(() => {
    if (
      state.lastTableEvent &&
      routeTableCode === state.lastTableEvent.table_code
    ) {
      setRouteMembershipStatus("idle");
      navigate(state.lastTableEvent.return_url ?? previousTableReturnUrl.current, { replace: true, state: { homeTab: "tables" } });
    }
  }, [navigate, routeTableCode, state.lastTableEvent]);

  useEffect(() => {
    if (!isSessionReady) return;

    if (rootLeaveTimeoutRef.current !== null) {
      window.clearTimeout(rootLeaveTimeoutRef.current);
      rootLeaveTimeoutRef.current = null;
    }

    if (!routeTableCode) {
      setRouteMembershipStatus("idle");

      if (tableCode && selfMemberId && !visitingGameActivity) {
        rootLeaveTimeoutRef.current = window.setTimeout(() => {
          socketActionsRef.current.leaveTable(
            (message) => alert(message),
            () => navigate("/", { replace: true, state: { homeTab: "tables" } })
          );
          rootLeaveTimeoutRef.current = null;
        }, 250);
      }

      return () => {
        if (rootLeaveTimeoutRef.current !== null) {
          window.clearTimeout(rootLeaveTimeoutRef.current);
          rootLeaveTimeoutRef.current = null;
        }
      };
    }

    if (tableCode && selfMemberId && tableCode !== routeTableCode) {
      if (leavingForRouteRef.current === routeTableCode) return;

      leavingForRouteRef.current = routeTableCode;
      socketActionsRef.current.leaveTable(
        (message) => {
          leavingForRouteRef.current = null;
          alert(message);
        },
        () => {
          leavingForRouteRef.current = null;
          setRouteMembershipStatus("checking");
          socketActionsRef.current.resolveTableRouteEntry(routeTableCode, (response) => {
            setRouteMembershipStatus(
              "status" in response && response.status === "member" ? "member" : "guest"
            );
          });
        }
      );
      return;
    }

    if (invalidInvitation) {
      setRouteMembershipStatus("guest");
      return;
    }

    if (tableCode === routeTableCode && selfMemberId) {
      setRouteMembershipStatus("member");
      return;
    }

    setRouteMembershipStatus("checking");
    socketActionsRef.current.resolveTableRouteEntry(routeTableCode, (response) => {
      setRouteMembershipStatus(
        "status" in response && response.status === "member" ? "member" : "guest"
      );
    });

    return () => {
      if (rootLeaveTimeoutRef.current !== null) {
        window.clearTimeout(rootLeaveTimeoutRef.current);
        rootLeaveTimeoutRef.current = null;
      }
    };
  }, [
    isSessionReady,
    navigate,
    invalidInvitation,
    location.search,
    visitingGameActivity,
    routeTableCode,
    selfMemberId,
    tableCode,
  ]);

  if (!isSessionReady) {
    return <AppLoadingScreen />;
  }

  if (!routeTableCode) {
    if (tableCode && !visitingGameActivity) {
      return <AppLoadingScreen />;
    }

    return <JoinScreen gamePlugin={gamePlugin} />;
  }

  if (
    (!state.tableView || tableCode !== routeTableCode) &&
    routeMembershipStatus !== "guest"
  ) {
    return <AppLoadingScreen />;
  }

  if (invalidInvitation || !state.tableView || tableCode !== routeTableCode || routeMembershipStatus === "guest") {
    return <JoinScreen gamePlugin={gamePlugin} urlTableCode={routeTableCode} />;
  }

  if (view === "game" && gameId) {
    const GameScreen = gamePlugin.GameScreen;

    return (
      <GameScreen
        gameId={gameId}
        mySeat={mySeat}
        onBackToLobby={() => setView("lobby")}
        features={gamePlugin.features}
      />
    );
  }

  return (
    <TableScreen
      gamePlugin={gamePlugin}
      onOpenGame={() => setView("game")}
    />
  );
}

export default function App({ gamePlugin }: { gamePlugin: FrontendGamePlugin }) {
  registerGameTranslations(gamePlugin.translations);
  useSystemDarkClass();
  useRestoreViewportAfterInputBlur();
  const GameProvider = gamePlugin.Provider ?? PassthroughProvider;

  return (
    <BrandingProvider branding={gamePlugin.branding}>
      <SessionProvider>
        <TableProvider>
          <TableSocketProvider>
            <SavedTablesProvider enabled={gamePlugin.features.accounts && (!!import.meta.env.VITE_CLERK_PUBLISHABLE_KEY || (import.meta.env.DEV && !!import.meta.env.VITE_PLAYTEST_TOKENS))}>
            <GroupsCacheProvider enabled={gamePlugin.features.accounts && (!!import.meta.env.VITE_CLERK_PUBLISHABLE_KEY || (import.meta.env.DEV && !!import.meta.env.VITE_PLAYTEST_TOKENS))}>
            <BrowserRouter>
              <GameProvider>
                <Routes>
                  <Route path="/" element={<AppContent gamePlugin={gamePlugin} />} />
                  <Route path="/g/:groupPublicId" element={<AppContent gamePlugin={gamePlugin} />} />
                  <Route path="/g/:groupPublicId/tournaments/:tournamentId" element={<AppContent gamePlugin={gamePlugin} />} />
                  <Route path="/g/:groupPublicId/activity" element={<AppContent gamePlugin={gamePlugin} />} />
                  <Route path="/:code" element={<AppContent gamePlugin={gamePlugin} />} />
                </Routes>
              </GameProvider>
            </BrowserRouter>
            </GroupsCacheProvider>
            </SavedTablesProvider>
          </TableSocketProvider>
        </TableProvider>
      </SessionProvider>
    </BrandingProvider>
  );
}
