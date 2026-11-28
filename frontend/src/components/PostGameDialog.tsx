import { useEffect, useRef, useState } from 'react';
import { Button, Dialog } from 'konsta/react';
import type { ComponentProps } from 'react';

import { useTranslation } from 'react-i18next';
import { importantGlassWithoutLightInsetShadow } from 'game-table/styles/glass';
import type { PostGameTeamPreference, PostGameTransitionView } from 'game-table/types/table';

function DialogButton(props: ComponentProps<typeof Button>) {
    return <Button large rounded colors={{
        fillBgIos: 'bg-ios-light-surface-variant active:bg-ios-light-surface dark:bg-ios-dark-surface-1-tint dark:active:bg-ios-dark-surface-variant',
        fillBgMaterial: 'bg-md-light-surface-variant dark:bg-md-dark-surface-variant',
        fillTextIos: 'text-black dark:text-white',
        fillTextMaterial: 'text-md-light-on-surface-variant dark:text-md-dark-on-surface-variant',
    }} {...props} />;
}

type Response = { keep_playing: boolean } | { team_preference: PostGameTeamPreference } | { selected_player: string };
type Props = {
    transition: PostGameTransitionView;
    selfId: string;
    promptContext?: string;
    memberNames?: Record<string, string>;
    canQueue?: boolean;
    inlinePlayConfirmation?: boolean;
    onCloseChooser?: () => void;
    showRandomChoice?: boolean;
    onQueue?: (onResult: (saved: boolean) => void) => void;
    onRespond: (transitionId: string, response: Response, onResult: (saved: boolean) => void) => void;
};

export default function PostGameDialog(props: Props) {
    if (props.inlinePlayConfirmation) return null;
    const notification = props.transition.selection_notifications?.[props.selfId];
    if (notification) return <SelectionNotice key={`${props.transition.id}:${notification.player}`} {...props} notification={notification} />;
    const player = props.transition.players[props.selfId];
    if (!player || !['keep_playing', 'team_choice', 'ready', 'partner_choice'].includes(player.decision)) return null;
    // A broadcast advancing the prompt resets pending/error/dismissed state.
    return <PlayerPrompt key={`${props.transition.id}:${props.selfId}:${player.decision}`} {...props} />;
}

function SelectionNotice({ notification, canQueue = false, onQueue, memberNames = {} }: Props & {
    notification: { challenger: string; player: string; random: boolean };
}) {
    const { t } = useTranslation();
    const [dismissed, setDismissed] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState(false);
    const mounted = useRef(true);
    const pendingRef = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    if (dismissed) return null;
    const title = t(notification.random ? 'table.queue.otherSelectedRandom' : 'table.queue.otherSelected', {
        challenger: memberNames[notification.challenger] ?? '', player: memberNames[notification.player] ?? '',
    });
    const join = () => {
        if (!canQueue || !onQueue || pendingRef.current) return;
        pendingRef.current = true;
        setPending(true);
        setError(false);
        onQueue(saved => {
            if (!mounted.current) return;
            pendingRef.current = false;
            setPending(false);
            if (saved) setDismissed(true); else setError(true);
        });
    };
    return <Dialog opened backdrop role="dialog" aria-label={title}
        title={<span className="mx-auto block max-w-[18rem] whitespace-normal wrap-anywhere text-center">{title}</span>}
        style={{ zIndex: 40, width: 'max-content', maxWidth: 'calc(100% - 2rem)' }}
        className={`${importantGlassWithoutLightInsetShadow} text-center [&>.flex-col:empty]:hidden [&>.flex-col]:!pb-2 [&>.flex:last-child]:!pt-0`}
        buttons={<div className="grid w-full gap-1 [&>button]:px-[2em]">
            <DialogButton disabled={pending} onClick={() => setDismissed(true)}>{t('table.queue.selectionOk')}</DialogButton>
            <DialogButton disabled={pending || !canQueue} onClick={join}>{t('table.queue.join')}</DialogButton>
            {error ? <p role="alert" className="px-4 pt-2 text-center text-sm text-red-600 dark:text-red-400">{t('table.queue.error')}</p> : null}
        </div>} />;
}

function PlayerPrompt({ transition, selfId, onRespond, promptContext, memberNames = {}, onCloseChooser, showRandomChoice = true }: Props) {
    const { t } = useTranslation();
    const player = transition.players[selfId];
    const [now, setNow] = useState(Date.now());
    const [pending, setPending] = useState(false);
    const [error, setError] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const pendingRef = useRef(false);
    const mounted = useRef(true);
    const deadline = player.deadline;
    const count = deadline === null ? null : Math.max(0, Math.ceil(deadline - now / 1000));
    const keepPlaying = player.decision === 'keep_playing';
    const teamChoice = player.decision === 'team_choice';
    const ready = player.decision === 'ready';
    const playerChoice = player.decision === 'partner_choice';
    const hasPrompt = keepPlaying || teamChoice || ready || playerChoice;
    const terminal = player.decision === 'left' || player.decision === 'timed_out';
    const disabled = pending || count === 0;

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => {
        if (deadline === null) return;
        const update = () => setNow(Date.now());
        update();
        const interval = window.setInterval(update, 250);
        const onVisibility = () => { if (!document.hidden) update(); };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.clearInterval(interval);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [deadline]);

    const respond = (response: Response) => {
        if (pendingRef.current || (deadline !== null && Date.now() / 1000 >= deadline)) return;
        pendingRef.current = true;
        setPending(true);
        setError(false);
        onRespond(transition.id, response, (saved) => {
            if (!mounted.current) return;
            if (!saved) {
                pendingRef.current = false;
                setPending(false);
                setError(true);
            }
            // Success waits for the authoritative table broadcast.
        });
    };
    if (dismissed) return null;

    const status = terminal
        ? t(player.decision === 'left' ? 'table.postGame.watching' : 'table.postGame.expired')
        : t(player.decision === 'waiting'
            ? transition.phase === 'winner_checks' ? 'table.postGame.waitingWinners'
                : transition.challengers?.includes(selfId) ? 'table.queue.waitingTurn' : 'table.queue.waitingChallengers'
            : 'table.postGame.waitingPlayers');
    const inviter = transition.invited_by?.[selfId];
    const title = ready ? t('table.queue.readyQuestion')
        : playerChoice ? t('table.queue.choosePlayer')
        : keepPlaying ? inviter
            ? transition.random_invites?.includes(selfId)
                ? t('table.queue.selectedRandom')
                : t('table.queue.selected', { name: memberNames[inviter] ?? '' })
            : t('table.postGame.keepPlayingQuestion')
        : teamChoice ? t('table.postGame.partnerQuestion') : undefined;

    return (
        <Dialog
            opened
            backdrop
            onBackdropClick={playerChoice && !pending ? onCloseChooser : undefined}
            role="dialog"
            aria-label={title ?? status}
            title={title ? <span className="mx-auto block max-w-[18rem] whitespace-normal wrap-anywhere text-center">{promptContext && <span className="block">{promptContext}</span>}{title}</span> : undefined}
            style={{ zIndex: 40, width: 'max-content', maxWidth: 'calc(100% - 2rem)' }}
            className={`${importantGlassWithoutLightInsetShadow} text-center [&>.flex-col:empty]:hidden [&>.flex-col]:!pb-2 [&>.flex:last-child]:!pt-0`}
            buttons={(
                <div className="grid w-full gap-1 [&>button]:px-[2em]">
                    {ready ? <>
                        <DialogButton disabled={disabled} onClick={() => respond({ keep_playing: true })}>
                            {t('table.queue.ready')}
                        </DialogButton>
                        <DialogButton disabled={disabled} onClick={() => respond({ keep_playing: false })}>
                            {t('table.queue.skip')}
                        </DialogButton>
                    </> : playerChoice ? <>
                    {(transition.selection_candidates ?? []).map(id => (
                        <DialogButton key={id} disabled={disabled} onClick={() => respond({ selected_player: id })}>
                            {memberNames[id] ?? id}
                        </DialogButton>
                    ))}
                        {showRandomChoice && <DialogButton disabled={disabled} onClick={() => respond({ selected_player: '__random__' })}>
                            {t('table.queue.either')}
                        </DialogButton>}
                        <DialogButton disabled={pending || (!onCloseChooser && count === 0)}
                            onClick={() => onCloseChooser ? onCloseChooser() : respond({ selected_player: '__cancel__' })}>
                            {t('table.queue.cancelChoice')}
                        </DialogButton>
                    </> : keepPlaying ? <>
                        <DialogButton disabled={disabled} onClick={() => respond({ keep_playing: true })}>
                            {t('table.postGame.keepPlaying')}
                        </DialogButton>
                        <DialogButton disabled={disabled} onClick={() => respond({ keep_playing: false })}>
                            {t('table.postGame.leave')}
                        </DialogButton>
                    </> : teamChoice ? <>
                        <DialogButton disabled={disabled} onClick={() => respond({ team_preference: 'same_team' })}>
                            {t('table.postGame.samePartner')}
                        </DialogButton>
                        <DialogButton disabled={disabled} onClick={() => respond({ team_preference: 'mix_it_up' })}>
                            {t('table.postGame.changePartner')}
                        </DialogButton>
                    </> : null}
                    {error ? <p role="alert" className="px-4 pt-2 text-center text-sm text-red-600 dark:text-red-400">
                        {t('table.postGame.saveError')}
                    </p> : null}
                    <p className="px-4 py-2 text-center text-sm tabular-nums text-black/55 dark:text-white/55">
                        {hasPrompt && count !== null
                            ? t(teamChoice || playerChoice ? 'table.postGame.chooseWithin' : 'table.postGame.spotExpires', { count })
                            : status}
                    </p>
                    {terminal ? <DialogButton onClick={() => setDismissed(true)}>
                        {t('table.action.done')}
                    </DialogButton> : null}
                </div>
            )}
        />
    );
}
