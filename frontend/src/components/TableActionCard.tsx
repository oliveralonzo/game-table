import { useId, type ComponentType } from "react";
import { Button, Card, Preloader } from "konsta/react";
export type TableAction = { key: string; label: string; selected?: boolean; Icon: ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" | "false" }>; tonal: boolean; green: boolean; disabled: boolean; pending: boolean; onClick: () => void };
export default function TableActionCard({ title, message, actions, pending = false }: { title: string; message: string; actions: TableAction[]; pending?: boolean }) {
    const messageId = useId();
    return (
<Card className="!mx-0 !mt-3 !mb-0" contentWrap={false}>
                    <div className="flex items-center gap-3 p-3 sm:gap-4 sm:p-4">
                        <div className="flex min-h-[calc(1.25em+0.25rem+35.75px)] min-w-0 flex-1 flex-col justify-center">
                            <h2 className="text-base font-semibold leading-tight">{title}</h2>
                            <p id={messageId} className="mt-1 text-[13px] leading-snug text-black/55 dark:text-white/55">{message}</p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                            {actions.map(action => <Button key={action.key} type="button" inline
                                aria-label={action.label} aria-pressed={action.selected} title={action.label} aria-describedby={messageId}
                                disabled={action.disabled || pending} aria-busy={action.pending} onClick={action.onClick}
                                tonal={action.tonal}
                                colors={action.tonal ? {
                                    tonalBgIos: "bg-black/5 dark:bg-white/10",
                                    tonalTextIos: "text-black/65 dark:text-white/70",
                                    tonalBgMaterial: "bg-black/5 dark:bg-white/10",
                                    tonalTextMaterial: "text-black/65 dark:text-white/70",
                                } : action.green ? {
                                    fillBgIos: "bg-green-600 active:bg-green-700 dark:bg-green-600 dark:active:bg-green-700",
                                    fillBgMaterial: "bg-green-600 active:bg-green-700 dark:bg-green-600 dark:active:bg-green-700",
                                    fillTextIos: "text-white", fillTextMaterial: "text-white",
                                } : undefined}
                                className="!h-12 !w-12 shrink-0 !rounded-xl !p-0 cursor-default transition-[filter] duration-150 enabled:active:brightness-90 [@media(hover:hover)_and_(pointer:fine)]:enabled:cursor-pointer [@media(hover:hover)_and_(pointer:fine)]:enabled:hover:brightness-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 motion-reduce:transition-none">
                                {action.pending ? <Preloader className="h-6 w-6" /> : <action.Icon size={24} aria-hidden="true" />}
                            </Button>)}
                        </div>
                    </div>
                </Card>
    );
}
