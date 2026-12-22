"use client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "@/lib/domain/types";
import { api } from "./api";
import { CloseIcon } from "./icons";
import { ProfileFields, readProfile } from "./profile-fields";

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.showModal(); heading.current?.focus(); }, []);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()} aria-label={title}>
      <div className="dialog-body">
        <header><h2 ref={heading} tabIndex={-1}>{title}</h2><button type="button" className="icon-button" onClick={() => ref.current?.close()} aria-label="Close"><CloseIcon /></button></header>
        {children}
      </div>
    </dialog>
  );
}

export function ProfileDialog({ user, onClose, onSaved, onLogOut }: { user: User; onClose: () => void; onSaved: (user: User) => void; onLogOut: () => void }) {
  const [error, setError] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const text = (name: string) => String(new FormData(form).get(name) ?? "");
    try { onSaved(await api<User>("/api/me", "PATCH", { ...readProfile(form), name: text("name"), address_line: text("address_line") })); onClose(); } catch (err) { setError((err as Error).message); }
  }
  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={save}>
        <div className="field-row field-row-2">
          <label className="field">Name<input name="name" defaultValue={user.name} required maxLength={60} /></label>
          <label className="field">House and street<input name="address_line" defaultValue={user.address.split(", ").slice(0, -2).join(", ")} maxLength={160} placeholder="Optional" /></label>
        </div>
        <ProfileFields user={user} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="button button-primary">Save profile</button>
          <button type="button" className="button button-quiet" onClick={onLogOut}>Log out</button>
        </div>
      </form>
    </Dialog>
  );
}

interface TokenRow { id: string; label: string; expires_at: string }

/** Creates a bearer token so another assistant can order as this user. */
export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const load = () => api<TokenRow[]>("/api/tokens").then(setTokens, (e: Error) => setError(e.message));
  useEffect(() => { void load(); }, []);
  const url = `${location.origin}/mcp`;

  async function create() {
    setError("");
    try { setToken((await api<{ token: string }>("/api/tokens", "POST", { label: `Assistant ${tokens.length + 1}` })).token); await load(); } catch (e) { setError((e as Error).message); }
  }
  async function revoke(id: string) { await api(`/api/tokens/${id}`, "DELETE"); await load(); }

  return (
    <Dialog title="Connect an assistant" onClose={onClose}>
      <p>Claude, Cursor or any MCP client can order for you with the same tools and the same limits Genie has.</p>
      {token ? (
        <>
          <p className="hint">Copy this now. The token is shown only once.</p>
          <h3>Claude Code</h3><Snippet text={`claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${token}"`} />
          <h3>Cursor, in mcp.json</h3><Snippet text={JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)} />
          <h3>Claude Desktop, in claude_desktop_config.json</h3><Snippet text={JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${token}` } } } }, null, 2)} />
        </>
      ) : <button type="button" className="button button-primary" onClick={create}>Create a token</button>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {tokens.length > 0 && (
        <><h3>Active tokens</h3><ul className="token-list">{tokens.map((t) => <li key={t.id}><span>{t.label}, until {new Date(t.expires_at).toLocaleDateString("en-IN")}</span><button type="button" className="button button-quiet" onClick={() => revoke(t.id)}>Revoke</button></li>)}</ul></>
      )}
    </Dialog>
  );
}

function Snippet({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="snippet"><pre tabIndex={0}>{text}</pre><button type="button" className="button button-quiet" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? "Copied" : "Copy"}</button></div>;
}
