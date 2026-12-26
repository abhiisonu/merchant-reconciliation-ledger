import { useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { TextField } from "./Fields.js";
import { Modal } from "./Modal.js";

type Props = { close: () => void; done: (login: string) => void; initialLogin?: string };

export function AccessDialog({ close, done, initialLogin }: Props) {
  const reset = initialLogin !== undefined;
  const title = reset ? "Reset password" : "Join a workspace";
  const formRef = useRef<HTMLFormElement>(null);
  const submit = useMutation({
    gcTime: 0,
    mutationFn: () => {
      const form = new FormData(formRef.current!);
      const body = {
        token: String(form.get("token")).trim(),
        login: String(form.get("login")).trim(),
        password: form.get("password"),
      };
      return apiFetch<{ login: string }>(reset ? "account-recovery/redeem" : "invitations/redeem", { body });
    },
    onSuccess: ({ login }) => done(login),
  });
  const busy = submit.isPending;
  return (
    <Modal open label={title} onClose={() => { if (!busy) close(); }}>
      <form ref={formRef} className="document-review" onSubmit={event => {
        event.preventDefault();
        if (!busy) submit.mutate();
      }}>
        <h3>{title}</h3>
        <p>{reset
          ? "Ask your workspace administrator for a one-time code. If you are an administrator, contact the deployment owner. Resetting closes all sessions for your account."
          : "Enter the invitation code from your workspace administrator. Choose your own username and password."}</p>
        <TextField label={reset ? "Recovery code" : "Invitation code"} name="token"
          labelClassName="field" className="input mono" autoComplete="off" required maxLength={160} />
        <TextField label={reset ? "Username" : "New username"} name="login"
          labelClassName="field" autoComplete="username" defaultValue={initialLogin}
          required maxLength={50} pattern={reset ? undefined : "[A-Za-z0-9_\\-]+"} />
        <TextField label={reset ? "New password (12 or more characters)" : "New password"}
          name="password" labelClassName="field" type="password" autoComplete="new-password"
          required minLength={12} maxLength={200} />
        {!reset && <p>Use at least 12 characters.</p>}
        {submit.isError && <p role="alert">{submit.error.message}</p>}
        <div className="row-gap">
          <button className="btn btn-primary" disabled={busy}>
            {busy ? (reset ? "Resetting…" : "Joining…") : (reset ? title : "Join workspace")}
          </button>
          <button className="btn" type="button" onClick={close} disabled={busy}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
