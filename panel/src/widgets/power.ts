// Power tile: lock, sleep, screen off right away; restart, shut down, sign out and hibernate need a
// press-and-hold, then count down on the PC with a big Cancel button here.

import { POWER_BUTTONS, isDelayedPower, type DelayedPowerCommand, type PowerCommand } from "../../../shared/deck.ts";
import { el, setText } from "../dom.ts";
import { icon, type IconName } from "../icons.ts";
import { pressable, tile, type Def, type WidgetContext } from "./context.ts";

type Button = Exclude<PowerCommand, "cancel">;

const BUTTONS: Record<Button, { label: string; icon: IconName }> = {
  lock: { label: "Lock", icon: "lock" },
  sleep: { label: "Sleep", icon: "sleep" },
  screenOff: { label: "Screen off", icon: "screenOff" },
  signout: { label: "Sign out", icon: "signout" },
  hibernate: { label: "Hibernate", icon: "hibernate" },
  restart: { label: "Restart", icon: "restart" },
  shutdown: { label: "Shut down", icon: "power" },
};

const DOING: Record<DelayedPowerCommand, string> = {
  shutdown: "Shutting down",
  restart: "Restarting",
  hibernate: "Hibernating",
  signout: "Signing out",
};

export function powerWidget(def: Def<"power">, ctx: WidgetContext): HTMLElement {
  const root = tile(def, "power");
  const buttons = def.buttons ?? [...POWER_BUTTONS];
  const grid = el("div", "power-grid");
  grid.style.setProperty("--count", String(buttons.length));

  for (const command of buttons) {
    const spec = BUTTONS[command];
    const hold = isDelayedPower(command);
    const btn = el("button", `power-btn power-${command}`);
    btn.type = "button";
    btn.setAttribute("aria-label", hold ? `${spec.label} (press and hold)` : spec.label);
    if (hold) btn.append(el("span", "hold-fill"));
    btn.append(icon(spec.icon), el("span", "power-label", spec.label));
    if (hold) btn.append(el("span", "hold-hint", "Hold"));
    pressable(btn, { hold, onPress: () => ctx.run(`power.${command}`) });
    grid.append(btn);
  }

  const doing = el("div", "power-doing");
  const seconds = el("span", "power-seconds");
  seconds.setAttribute("aria-hidden", "true");
  const announce = el("span", "sr-only");
  announce.setAttribute("aria-live", "assertive");
  const cancel = el("button", "power-cancel", icon("close"), el("span", "", "Cancel"));
  cancel.type = "button";
  pressable(cancel, { onPress: () => ctx.run("power.cancel") });
  const pending = el("div", "power-pending", el("div", "power-count", doing, seconds), cancel, announce);
  pending.hidden = true;

  const error = el("div", "power-error");
  error.setAttribute("role", "alert");
  error.hidden = true;

  // Next to the name, where there is room for it: under the keys it would make them move.
  root.append(el("div", "power-head", el("div", "label", def.title ?? "Power"), error), grid, pending);

  let announced = "";
  ctx.sub("power", (p) => {
    const waiting = p?.pending ?? null;
    pending.hidden = waiting === null;
    grid.hidden = waiting !== null;
    root.classList.toggle("counting", waiting !== null);
    if (waiting) {
      setText(doing, `${DOING[waiting.command]} in`);
      setText(seconds, String(waiting.secondsLeft));
      const line = `${DOING[waiting.command]} in ${waiting.secondsLeft} seconds. Cancel to stop it.`;
      if (announced !== waiting.command) {
        announced = waiting.command;
        setText(announce, line);
      }
    } else {
      announced = "";
      setText(announce, "");
    }
    error.hidden = !p?.error;
    setText(error, p?.error ?? "");
  });
  return root;
}
