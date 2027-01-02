// The first run (§26.10, FR-250): four short steps from nothing to a working panel. It
// talks to a server that exists only until the first administrator does.

import { useEffect, useState } from "react";
import { startCommand } from "./admin/model";
import { login } from "./api";
import { LANGS, type Lang } from "./i18n";
import { useT } from "./i18n-context";

export interface SetupAbout {
  readonly adapters: readonly string[];
  /** Where the settings will live. */
  readonly folder: string;
  readonly name: string;
}

type Step = "code" | "admin" | "name" | "agent" | "starting";
const STEPS: readonly Step[] = ["code", "admin", "name", "agent"];

async function post<T>(path: string, body: unknown): Promise<T> {
  const reply = await fetch(`api/setup${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = (await reply.json().catch(() => ({}))) as T & {
    error?: string;
    problems?: { address: string; message: string }[];
  };
  if (reply.ok) return parsed;
  const problem = parsed.problems?.[0];
  throw new Error(
    problem !== undefined
      ? `${problem.address}: ${problem.message}`
      : (parsed.error ?? `HTTP ${reply.status}`),
  );
}

export function SetupPage(props: {
  lang: Lang;
  onLang: (lang: Lang) => void;
  /** For tests: a later step at once. */
  start?: Step;
  about?: SetupAbout;
}): React.JSX.Element {
  const t = useT();
  const [step, setStep] = useState<Step>(props.start ?? "code");
  const [about, setAbout] = useState<SetupAbout | undefined>(props.about);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState({
    code: "",
    user: "",
    password: "",
    again: "",
    name: props.about?.name ?? "",
    agent: "",
    type: "",
    cwd: "",
    command: "",
  });
  const patch = (part: Partial<typeof data>): void => setData({ ...data, ...part });
  const input = (
    key: keyof typeof data,
    label: string,
    more: React.InputHTMLAttributes<HTMLInputElement> = {},
  ): React.JSX.Element => (
    <label className="setup-field">
      <span>{t(label)}</span>
      <input
        type="text"
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        {...more}
        value={data[key]}
        onChange={(event) => patch({ [key]: event.target.value })}
      />
    </label>
  );

  const attempt = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await run();
    } catch (cause) {
      setError(t(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setBusy(false);
    }
  };
  const finish = (withAgent: boolean): Promise<void> =>
    attempt(async () => {
      const command = startCommand(data.type, data.command);
      await post("/finish", {
        code: data.code,
        admin: { name: data.user, password: data.password },
        name: data.name,
        ...(withAgent
          ? { agent: { name: data.agent, type: data.type, cwd: data.cwd, command } }
          : {}),
      });
      setStep("starting");
    });

  // The setup server closes and the panel opens at the same address: sign in there with
  // the password that has just been chosen.
  useEffect(() => {
    if (step !== "starting") return;
    const timer = setInterval(async () => {
      const reply = await fetch("api/setup").catch(() => undefined);
      if (reply === undefined) return;
      const state = (await reply.json().catch(() => ({}))) as {
        setup?: boolean;
        problem?: string;
      };
      if (state.setup === true) {
        if (state.problem === undefined) return;
        clearInterval(timer);
        setError(state.problem);
        setStep("agent");
        return;
      }
      clearInterval(timer);
      await login(data.password, data.user).catch(() => undefined); // the panel will ask
      location.reload();
    }, 500);
    return () => clearInterval(timer);
  }, [step, data.password, data.user]);

  const next: Readonly<Record<Step, { ready: boolean; go: () => Promise<void> }>> = {
    code: {
      ready: data.code.replace(/[^0-9a-z]/gi, "").length === 12,
      go: () =>
        attempt(async () => {
          const reply = await post<SetupAbout>("/code", { code: data.code });
          setAbout(reply);
          patch({
            name: reply.name,
            type: reply.adapters.includes("claude") ? "claude" : (reply.adapters[0] ?? ""),
            cwd: reply.folder,
          });
          setStep("admin");
        }),
    },
    admin: {
      ready: data.user.trim() !== "" && data.password !== "" && data.password === data.again,
      go: async () => setStep("name"),
    },
    name: { ready: true, go: async () => setStep("agent") },
    agent: {
      ready: data.agent.trim() !== "" && startCommand(data.type, data.command).length > 0,
      go: () => finish(true),
    },
    starting: { ready: false, go: async () => undefined },
  };
  const at = STEPS.indexOf(step);

  return (
    <div className="login-screen">
      <form
        className="login-card setup-card"
        onSubmit={(event) => {
          event.preventDefault();
          if (next[step].ready && !busy) void next[step].go();
        }}
      >
        <img className="login-logo" src="assets/logo.png" alt="Muxeon" />
        {step === "starting" ? (
          <p aria-live="polite">{t("Muxeon is starting…")}</p>
        ) : (
          <p className="settings-note">
            {t("Step")} {at + 1} / {STEPS.length}
          </p>
        )}
        {step === "code" && (
          <>
            <h1>{t("Setting up Muxeon")}</h1>
            {input("code", "Code from the terminal", {
              placeholder: "XXXX-XXXX-XXXX",
              className: "setup-code",
            })}
            <select
              className="settings-select"
              aria-label={t("Language")}
              value={props.lang}
              onChange={(event) => props.onLang(event.target.value as Lang)}
            >
              {LANGS.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </>
        )}
        {step === "admin" && (
          <>
            <h1>{t("You — the administrator")}</h1>
            {input("user", "Login", { autoComplete: "username" })}
            {input("password", "Password", { type: "password", autoComplete: "new-password" })}
            {input("again", "Password once more", {
              type: "password",
              autoComplete: "new-password",
            })}
            {data.again !== "" && data.again !== data.password && (
              <p className="error">{t("The passwords differ")}</p>
            )}
          </>
        )}
        {step === "name" && (
          <>
            <h1>{t("What to call this server")}</h1>
            {input("name", "Instance name")}
            <p className="settings-note">{t("Shown at the top of the panel")}</p>
          </>
        )}
        {step === "agent" && (
          <>
            <h1>{t("The first agent")}</h1>
            <label className="setup-field">
              <span>{t("What to run")}</span>
              <select
                className="settings-select"
                value={data.type}
                onChange={(event) => patch({ type: event.target.value })}
              >
                {about?.adapters.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </label>
            {input("agent", "Name")}
            {input("cwd", "Working folder")}
            {input("command", "Start command", {
              placeholder: startCommand(data.type, "").join(" "),
            })}
          </>
        )}
        {error !== undefined && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {step !== "starting" && (
          <div className="setup-buttons">
            {at > 1 && (
              <button
                type="button"
                className="plain"
                onClick={() => setStep(STEPS[at - 1] ?? "admin")}
              >
                {t("Back")}
              </button>
            )}
            {step === "agent" && (
              <button
                type="button"
                className="plain"
                disabled={busy}
                onClick={() => void finish(false)}
              >
                {t("Without an agent")}
              </button>
            )}
            <button type="submit" disabled={busy || !next[step].ready}>
              {t(step === "agent" ? "Finish" : "Next")}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
