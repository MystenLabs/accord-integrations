'use client';
import { useChat } from '@ai-sdk/react';
import { WorkflowChatTransport } from '@ai-sdk/workflow/client';
import { isAccordPurchasePart, PurchaseCard } from '@getaccord/ai-sdk/react';
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessage } from 'ai';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';

type Flow = 'chat' | 'durable';
const RUN_KEY = 'accord-trip-durable-run';
/** The durable chat's messages up to its last request, kept so a reconnect after a restart shows them again. */
const MESSAGES_KEY = 'accord-trip-durable-messages';

const SUGGESTIONS = ['Book my NYC trip: flight, hotel and car', 'What can my agent still spend?', 'Who sells hotels?'];

/** The purchase this card is for: its purchaseRef once Accord has answered, else the one it will get. */
function purchaseKey(part: { toolCallId: string; input?: unknown; output?: unknown }): string {
  const out = part.output as { purchaseRef?: string; linkId?: string } | undefined;
  const given = (part.input as { purchaseRef?: unknown } | undefined)?.purchaseRef;
  const ref = out?.purchaseRef ?? out?.linkId ?? (typeof given === 'string' && given ? given : part.toolCallId);
  return ref.startsWith('aisdk:') ? ref : `aisdk:${ref}`;
}

/** True when a later card in the same message is for the same purchase. */
function supersededPurchase(parts: UIMessage['parts'], i: number): boolean {
  const key = purchaseKey(parts[i] as never);
  return parts.slice(i + 1).some((p) => isAccordPurchasePart(p) && purchaseKey(p) === key);
}

/** Plain text with https links made clickable (nothing else is rendered as markup). */
function Linked({ text }: { text: string }) {
  const parts = text.split(/(https:\/\/[^\s)]+)/g);
  return (
    <>
      {parts.map((p, i) =>
        /^https:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noreferrer noopener" className="break-all font-medium underline underline-offset-4">
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

const TOOL_LABEL: Record<string, string> = {
  'tool-checkLimits': 'Checked what your agent can spend',
  'tool-findSellers': 'Looked up sellers',
};

function ToolNote({ part }: { part: { type: string; state: string } }) {
  const done = part.state === 'output-available';
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span aria-hidden className={`size-1.5 rounded-full ${done ? 'bg-emerald-500' : 'animate-pulse bg-amber-500'}`} />
      {TOOL_LABEL[part.type] ?? part.type.replace(/^tool-/, '')}
      {done ? '' : '…'}
    </div>
  );
}

/** Switches between light and dark. It shows what it switches to (a moon in light mode, a sun in dark mode). */
function ThemeToggle() {
  const [dark, setDark] = useState(false);
  // Follows the device's theme until the person picks one here (or the page says ?theme=light|dark).
  const picked = useRef(false);
  useEffect(() => {
    const q = new URLSearchParams(location.search).get('theme');
    if (q === 'dark' || q === 'light') {
      setDark(q === 'dark');
      picked.current = true;
      return;
    }
    const media = matchMedia('(prefers-color-scheme: dark)');
    setDark(media.matches);
    const follow = (e: MediaQueryListEvent) => {
      if (!picked.current) setDark(e.matches);
    };
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, []);
  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle('dark', dark);
    el.classList.toggle('light', !dark);
  }, [dark]);
  const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  return (
    <button type="button" onClick={() => {
        picked.current = true;
        setDark(!dark);
      }} aria-label={label} title={label} className="inline-flex size-8 items-center justify-center rounded-md border text-muted-foreground hover:bg-accent hover:text-foreground">
      {dark ? (
        <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}

function DeclineSwitch() {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/test-mode', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seller: 'ridenow', decline: !on }) });
      if (r.ok) setOn(((await r.json()) as { declining: boolean }).declining);
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={busy}
        onClick={flip}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-primary' : 'bg-input'}`}
      >
        <span className={`inline-block size-4 rounded-full bg-background shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
      </button>
      RideNow declines (test mode)
    </label>
  );
}

function Shell({ flow, mode, children }: { flow: Flow; mode?: 'test' | 'live'; children: ReactNode }) {
  const tab = (f: Flow, href: string, label: string) => (
    <a href={href} aria-current={flow === f ? 'page' : undefined} className={`rounded-md px-2.5 py-1 text-sm ${flow === f ? 'bg-muted font-medium' : 'text-muted-foreground hover:text-foreground'}`}>
      {label}
    </a>
  );
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-4">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-background/90 py-3 backdrop-blur">
        <div className="flex items-center gap-2">
          <span className="text-base font-semibold">Trip booker</span>
          {mode === 'test' && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-400/15 dark:text-amber-200">Test mode</span>}
          {mode === 'live' && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200">Live</span>}
        </div>
        <nav className="flex items-center gap-1">
          {tab('chat', '/', 'Chat')}
          {tab('durable', '/durable', 'Durable')}
          <ThemeToggle />
        </nav>
      </header>
      {children}
    </div>
  );
}

type Status = { mode: 'test' | 'live'; locked: boolean; unlocked: boolean; problem: string | null };

/** Locked app: asks for its access password. */
function Unlock({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await fetch('/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) });
      if (r.ok) onDone();
      else setError(((await r.json().catch(() => ({}))) as { message?: string }).message ?? 'That password didn’t work.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-3 py-16">
      <h1 className="text-xl font-semibold">This app is locked</h1>
      <p className="text-sm text-muted-foreground">Its agent can spend money, so only people with the access password can use it.</p>
      <input
        type="password"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        autoFocus
        aria-label="Access password"
        placeholder="Access password"
        className="h-10 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {error && <p className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      <button type="submit" disabled={busy || !pw} className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
        {busy ? 'Checking…' : 'Unlock'}
      </button>
    </form>
  );
}

/** Checks the app is safe to use before showing the chat: Live needs a password; locked apps ask for it. */
export function Chat({ flow }: { flow: Flow }) {
  const [status, setStatus] = useState<Status>();
  const [failed, setFailed] = useState(false);
  const load = () =>
    fetch('/api/status')
      .then((r) => r.json() as Promise<Status>)
      .then(setStatus)
      .catch(() => setFailed(true));
  useEffect(() => {
    load();
  }, []);

  if (failed) return <Shell flow={flow}><p className="py-16 text-sm text-muted-foreground">Couldn’t reach this app’s server. Reload to try again.</p></Shell>;
  if (!status) return <Shell flow={flow}><p className="py-16 text-sm text-muted-foreground">Loading…</p></Shell>;
  if (status.problem) {
    return (
      <Shell flow={flow} mode={status.mode}>
        <section role="alert" className="my-16 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900 dark:border-red-400/30 dark:bg-red-400/10 dark:text-red-200">
          <h1 className="mb-1 font-semibold">Not set up yet</h1>
          {status.problem}
        </section>
      </Shell>
    );
  }
  if (status.locked && !status.unlocked) return <Shell flow={flow} mode={status.mode}><Unlock onDone={load} /></Shell>;
  return <Conversation flow={flow} status={status} />;
}

function Conversation({ flow, status }: { flow: Flow; status: Status }) {
  const [activeRun, setActiveRun] = useState<string | undefined>();
  const [saved, setSaved] = useState<UIMessage[] | undefined>();
  const [ready, setReady] = useState(flow === 'chat');
  useEffect(() => {
    if (flow !== 'durable') return;
    // A durable run still going (after a refresh or a server restart): its messages and run ID, to reconnect.
    const run = localStorage.getItem(RUN_KEY) ?? undefined;
    setActiveRun(run);
    try {
      if (run) setSaved(JSON.parse(localStorage.getItem(MESSAGES_KEY) ?? '[]') as UIMessage[]);
    } catch {
      setSaved(undefined);
    }
    setReady(true);
  }, [flow]);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    fetch('/api/sellers')
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : {}))
      .then(setNames)
      .catch(() => undefined);
  }, []);
  if (!ready) return <Shell flow={flow} mode={status.mode}><p className="py-16 text-sm text-muted-foreground">Loading…</p></Shell>;
  return <ChatBody flow={flow} status={status} activeRun={activeRun} saved={saved} names={names} />;
}

function ChatBody({ flow, status, activeRun, saved, names }: { flow: Flow; status: Status; activeRun?: string; saved?: UIMessage[]; names: Record<string, string> }) {

  const transport = useMemo(
    () =>
      flow === 'durable'
        ? new WorkflowChatTransport<UIMessage>({
            api: '/api/durable',
            onChatSendMessage: (res) => {
              const id = res.headers.get('x-workflow-run-id');
              if (id) localStorage.setItem(RUN_KEY, id);
            },
            onChatEnd: () => {
              localStorage.removeItem(RUN_KEY);
              localStorage.removeItem(MESSAGES_KEY);
            },
            prepareReconnectToStreamRequest: ({ api, ...rest }) => {
              const id = localStorage.getItem(RUN_KEY);
              if (!id) throw new Error('No durable run to reconnect to.');
              return { ...rest, api: `/api/durable/${encodeURIComponent(id)}/stream` };
            },
          })
        : new DefaultChatTransport<UIMessage>({ api: '/api/chat' }),
    [flow],
  );

  const { messages, sendMessage, status: chatStatus, addToolApprovalResponse, error, resumeStream, clearError } = useChat({
    id: flow,
    transport,
    ...(saved?.length ? { messages: saved } : {}),
    resume: flow === 'durable' && !!activeRun,
    // After the person answers an in-chat approval, carry on by itself.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });

  const [input, setInput] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);
  const busy = chatStatus === 'submitted' || chatStatus === 'streaming';

  // Durable: keep the messages up to the last request, so a reconnect (which replays the answer) shows them again.
  useEffect(() => {
    if (flow !== 'durable' || !messages.length) return;
    const lastUser = messages.map((m) => m.role).lastIndexOf('user');
    try {
      localStorage.setItem(MESSAGES_KEY, JSON.stringify(messages.slice(0, lastUser + 1)));
    } catch {
      // Storage full or blocked: a reconnect then shows the answer without the question.
    }
  }, [flow, messages]);

  // Durable: the server went away mid-run (a restart, a deploy). The run carries on there; reconnect once it's back.
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    if (flow !== 'durable' || !error || !localStorage.getItem(RUN_KEY)) return;
    setReconnecting(true);
    let stop = false;
    const tick = async () => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 3000));
        const up = await fetch('/api/status').then((r) => r.ok).catch(() => false);
        if (up && !stop) {
          clearError();
          setReconnecting(false);
          await resumeStream().catch(() => undefined);
          return;
        }
      }
    };
    tick();
    return () => {
      stop = true;
    };
  }, [flow, error, clearError, resumeStream]);
  const send = (text: string) => {
    if (!text.trim() || busy) return;
    sendMessage({ text });
    setInput('');
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(input);
  };

  return (
    <Shell flow={flow} mode={status.mode}>
      {status.mode === 'test' && !status.locked && (
        <p role="note" className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">
          Anyone with this app’s link can use it to spend up to this agent key’s limits (test money). Set ACCESS_PASSWORD to lock it.
        </p>
      )}
      <main className="flex flex-1 flex-col gap-4 py-6">
        {messages.length === 0 && (
          <section className="flex flex-1 flex-col justify-center gap-4 py-10">
            <h1 className="text-2xl font-semibold tracking-tight">Book a trip with money your agent can't misspend</h1>
            <p className="text-sm text-muted-foreground">
              {flow === 'chat'
                ? 'Your agent holds a flight, a hotel and a car, then pays all three together in one step. If one says no, nobody is paid and every hold comes back. Over $500, it asks you first.'
                : "The same agent as a durable workflow. It keeps going through restarts and deploys, and never pays twice. If a trip needs your approval in Accord, it waits for you without running up compute."}
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" onClick={() => send(s)} className="rounded-full border px-3 py-1.5 text-sm hover:bg-accent">
                  {s}
                </button>
              ))}
            </div>
          </section>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex flex-col gap-3 ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
            {m.parts.map((part, i) => {
              // A replayed durable run (after a restart) can show the same purchase twice: keep only its latest card.
              if (isAccordPurchasePart(part) && supersededPurchase(m.parts, i)) return null;
              if (part.type === 'text') {
                return m.role === 'user' ? (
                  <p key={i} className="max-w-[85%] rounded-2xl bg-primary px-3.5 py-2 text-sm text-primary-foreground">
                    {part.text}
                  </p>
                ) : (
                  <p key={i} className="max-w-[95%] whitespace-pre-wrap text-sm leading-relaxed">
                    <Linked text={part.text} />
                  </p>
                );
              }
              if (isAccordPurchasePart(part)) {
                return (
                  <PurchaseCard
                    key={part.toolCallId}
                    part={part}
                    onDecide={addToolApprovalResponse}
                    onApprovedInAccord={flow === 'chat' ? () => send("I've approved it in Accord. Please finish booking.") : undefined}
                    sellerNames={names}
                  />
                );
              }
              if (part.type.startsWith('tool-')) return <ToolNote key={i} part={part as { type: string; state: string }} />;
              return null;
            })}
          </div>
        ))}
        {chatStatus === 'submitted' && <p className="text-xs text-muted-foreground">Thinking…</p>}
        {reconnecting && <p className="text-sm text-muted-foreground">The server restarted. Your purchase carries on there; reconnecting…</p>}
        {error && !reconnecting && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-400/30 dark:bg-red-400/10 dark:text-red-200">{error.message}</p>}
        <div ref={end} />
      </main>

      <footer className="sticky bottom-0 flex flex-col gap-2 border-t bg-background/90 py-3 backdrop-blur">
        <form onSubmit={onSubmit} className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask your agent to book something…"
            className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Message"
          />
          <button type="submit" disabled={busy || !input.trim()} className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
            Send
          </button>
        </form>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {status.mode === 'test' ? <DeclineSwitch /> : <span />}
          <span className="text-xs text-muted-foreground">
            Limits are enforced by{' '}
            <a href="https://useaccord.ai" target="_blank" rel="noreferrer" className="underline underline-offset-4">
              Accord
            </a>{' '}
            when money moves.
          </span>
        </div>
      </footer>
    </Shell>
  );
}
