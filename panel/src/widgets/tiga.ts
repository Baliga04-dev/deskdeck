// Tiga tiles: the conversation with Tiga (type or use the keyboard's microphone), Confirm / Cancel
// for anything Tiga wants a tap for, and a status tile with pause / resume and due reminders.

import type { TigaAction, TigaMessage, TigaState } from "../../../shared/protocol.ts";
import { el, setText } from "../dom.ts";
import { icon, setIcon } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

const MAX_INPUT = 500;

function statusOf(t: TigaState | null | undefined): { text: string; tone: "ok" | "busy" | "paused" | "off" } {
  if (!t?.connected) return t?.error ? { text: "Offline", tone: "off" } : { text: "Connecting", tone: "busy" };
  if (t.busy) return { text: "Thinking", tone: "busy" };
  if (t.paused) return { text: "Paused", tone: "paused" };
  return { text: "Ready", tone: "ok" };
}

function statusPill(): { node: HTMLElement; set: (t: TigaState | null | undefined) => void } {
  const node = el("span", "t-pill");
  return {
    node,
    set: (t) => {
      const s = statusOf(t);
      node.dataset.tone = s.tone;
      setText(node, s.text);
    },
  };
}

// ---------------------------------------------------------------- conversation

function confirmCard(a: TigaAction, ctx: WidgetContext): HTMLElement {
  const card = el("div", "t-confirm");
  card.dataset.outcome = a.outcome || "waiting";
  const what = a.summary.replace(/\(\)$/, "") || a.tool;
  card.append(el("div", "t-confirm-head", icon("bell"), el("span", "", "Needs your tap")), el("p", "t-confirm-what", what));

  if (a.outcome === "confirmed") card.append(el("p", "t-outcome ok", "Done."));
  else if (a.outcome === "cancelled") card.append(el("p", "t-outcome", "Cancelled."));
  else if (a.outcome === "failed") card.append(el("p", "t-outcome bad", `Didn't work: ${a.error || "unknown problem"}`));
  else {
    const working = a.outcome === "working";
    const yes = el("button", "t-btn go", icon("check"), el("span", "", working ? "Working…" : "Confirm"));
    const no = el("button", "t-btn", icon("close"), el("span", "", "Cancel"));
    for (const b of [yes, no]) {
      b.type = "button";
      b.disabled = working;
    }
    yes.setAttribute("aria-label", `Confirm: ${what}`);
    no.setAttribute("aria-label", `Cancel: ${what}`);
    pressable(yes, { onPress: () => ctx.run("tiga.confirm", { id: a.pendingId }) });
    pressable(no, { onPress: () => ctx.run("tiga.cancel", { id: a.pendingId }) });
    card.append(el("div", "t-confirm-actions", yes, no));
  }
  return card;
}

function messageNode(m: TigaMessage, ctx: WidgetContext): HTMLElement {
  const li = el("li", `t-msg ${m.from}${m.failed ? " failed" : ""}`);
  li.append(el("span", "sr-only", m.from === "you" ? "You said: " : "Tiga: "), el("p", "t-text", m.text));
  for (const a of m.actions) {
    if (a.status === "needs_confirmation" && a.pendingId) li.append(confirmCard(a, ctx));
    else if (!a.ok) li.append(el("p", "t-outcome bad", `${a.tool}: ${a.error || "failed"}`));
  }
  return li;
}

/** Changes that need the conversation redrawn (not the status or reminders). */
function signature(t: TigaState | null | undefined): string {
  if (!t) return "";
  return `${t.busy}|` + t.messages.map((m) => `${m.id}:${m.actions.map((a) => a.outcome).join(",")}`).join(";");
}

export function tigaChatWidget(def: Def<"tiga-chat">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "tiga-chat");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", def.title ?? "Tiga");
  const pill = statusPill();
  const clear = el("button", "t-link", "Clear");
  clear.type = "button";
  clear.setAttribute("aria-label", "Clear the conversation on this panel");
  pressable(clear, { onPress: () => ctx.run("tiga.clear") });

  const log = el("ol", "t-log");
  log.setAttribute("aria-live", "polite");
  log.setAttribute("aria-relevant", "additions");
  const empty = el(
    "div",
    "t-empty",
    el("p", "t-empty-title", "Ask Tiga anything"),
    el("p", "", "Type below, or tap the microphone on your keyboard to talk. The buttons beside this run common requests."),
  );
  const thinking = el("div", "t-thinking", el("span", "dots", el("i"), el("i"), el("i")), el("span", "", "Tiga is thinking"));
  thinking.setAttribute("role", "status");

  const input = el("input", "t-input");
  input.type = "text";
  input.enterKeyHint = "send";
  input.autocomplete = "off";
  input.maxLength = MAX_INPUT;
  input.placeholder = "Ask Tiga…";
  input.setAttribute("aria-label", "Message for Tiga");
  const send = el("button", "t-send", icon("send"));
  send.type = "button";
  send.setAttribute("aria-label", "Send to Tiga");
  const done = el("button", "t-done", "Done");
  done.type = "button";
  done.setAttribute("aria-label", "Close the keyboard");
  const form = el("div", "t-compose", input, send, done);

  root.append(el("div", "t-head", el("div", "label", def.title ?? "Tiga"), pill.node, clear), log, empty, thinking, form);

  let busy = false;
  const syncSend = () => {
    send.disabled = busy || input.value.trim() === "";
  };
  const submit = async () => {
    const text = input.value.trim();
    if (!text || busy) return;
    send.disabled = true;
    if (await ctx.run("tiga.ask", { text })) input.value = "";
    syncSend();
  };
  input.addEventListener("input", syncSend);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  });
  send.addEventListener("click", () => void submit());

  // With the keyboard up there is little screen left: the chat takes all of it until Done.
  const focusMode = (on: boolean) => {
    root.classList.toggle("focused", on);
    document.body.classList.toggle("typing", on);
    if (on) requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
  };
  input.addEventListener("focus", () => focusMode(true));
  input.addEventListener("blur", () => {
    // Let a tap on Send or a Confirm button land before the layout changes back.
    window.setTimeout(() => {
      if (document.activeElement !== input && !root.contains(document.activeElement)) focusMode(false);
    }, 150);
  });
  done.addEventListener("click", () => {
    input.blur();
    focusMode(false);
  });

  let shown = "";
  ctx.sub("tiga", (t) => {
    pill.set(t);
    busy = t?.busy === true;
    thinking.hidden = !busy;
    syncSend();
    const sig = signature(t);
    if (sig === shown) return;
    shown = sig;
    const messages = t?.messages ?? [];
    empty.hidden = messages.length > 0 || busy;
    log.hidden = messages.length === 0;
    log.replaceChildren(...messages.map((m) => messageNode(m, ctx)));
    requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
  });
  return root;
}

// ---------------------------------------------------------------- today: due reminders, pause / resume

export function tigaStatusWidget(def: Def<"tiga-status">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "tiga-status");
  const detail = el("p", "t-detail");
  const reminderText = el("span", "t-reminder-text");
  const more = el("span", "t-more");
  const doneBtn = el("button", "t-btn small", icon("check"), el("span", "", "Done"));
  doneBtn.type = "button";
  const reminder = el("div", "t-reminder", el("span", "t-bell", icon("bell")), reminderText, more, doneBtn);
  const pauseSvg = icon("pause");
  const pauseText = el("span", "", "Pause");
  const pause = el("button", "t-pause", pauseSvg, pauseText);
  pause.type = "button";

  root.append(el("div", "t-head", el("div", "label", def.title ?? "Today")), el("div", "t-body", el("div", "t-info", detail, reminder), pause));

  let firstReminder: number | null = null;
  let paused = false;
  pressable(doneBtn, { onPress: () => (firstReminder === null ? undefined : ctx.run("tiga.reminderDone", { id: firstReminder })) });
  pressable(pause, { onPress: () => ctx.run(paused ? "tiga.resume" : "tiga.pause") });

  ctx.sub("tiga", (t) => {
    const online = t?.connected === true;
    paused = t?.paused === true;
    root.classList.toggle("offline", !online);
    pause.classList.toggle("resume", paused);
    pause.disabled = !online || t?.busy === true;
    setIcon(pauseSvg, paused ? "play" : "pause");
    setText(pauseText, paused ? "Resume" : "Pause");
    pause.setAttribute("aria-label", paused ? "Resume Tiga" : "Pause Tiga (it stops doing anything until resumed)");

    const reminders = online && t ? t.reminders : [];
    const first = reminders[0];
    firstReminder = first?.id ?? null;
    reminder.hidden = !first;
    if (first) {
      setText(reminderText, first.text);
      setText(more, reminders.length > 1 ? `+${reminders.length - 1}` : "");
      doneBtn.setAttribute("aria-label", `Mark done: ${first.text}`);
    }
    detail.hidden = Boolean(first);
    setText(
      detail,
      !t ? "Waiting for the PC…" : !online ? (t.error ?? "Connecting to Tiga…") : paused ? "Paused: Tiga won't act until you resume it." : "Nothing due right now.",
    );
  });
  return root;
}
