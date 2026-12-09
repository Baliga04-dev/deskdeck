// Pretend Tiga for demo mode: a few canned answers, one action that waits for a tap, a reminder,
// and "Tiga stop" / "resume". Enough to try the Tiga page without Tiga running.

import type { TigaBackend, TigaPhoneState, TigaReply } from "./client.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class DemoTigaBackend implements TigaBackend {
  #paused = false;
  #reminders = [
    { id: 1, text: "Call Ravi about the bakery site" },
    { id: 2, text: "Send the Corner Cafe proposal" },
  ];
  #pending = 0;
  #delayMs: number;

  constructor(delayMs = 900) {
    this.#delayMs = delayMs;
  }

  async state(): Promise<TigaPhoneState> {
    return { paused: this.#paused, reminders: [...this.#reminders] };
  }

  async command(text: string): Promise<TigaReply> {
    await sleep(this.#delayMs);
    const t = text.toLowerCase();
    const say = (reply: string, actions: TigaReply["actions"] = []): TigaReply => ({ reply, mode: "demo", actions });
    if (/^\s*(tiga[,\s]+)?(stop|halt)\b/.test(t)) {
      this.#paused = true;
      return say("Stopped. I won't do anything until you say resume.");
    }
    if (/^\s*(tiga[,\s]+)?(resume|unpause|carry on)\b/.test(t)) {
      this.#paused = false;
      return say("Back on. What's next?");
    }
    if (this.#paused) return say("I'm paused. Say resume when you want me back.");
    if (/briefing|good morning|today/.test(t)) {
      return say(
        "Good morning. 3 replies came in overnight; one is warm (Corner Cafe wants a call). " +
          "24°C, light rain after 4 pm. First up: call Ravi at 11.",
      );
    }
    if (/waiting|follow[- ]?up|owe/.test(t)) {
      return say("Two people are waiting on you: Priya at Tulasi Clinic since Monday, and Arjun at Bake House since yesterday.");
    }
    if (/focus/.test(t)) return say("Focus session started: 25 minutes. I'll keep quiet until 11:05.");
    if (/repl|mail|inbox/.test(t)) {
      const id = `demo-${++this.#pending}`;
      return say("Priya asked for a quote. I drafted a short reply with the rate card attached.", [
        { tool: "send_email", ok: true, status: "needs_confirmation", pending_id: id, summary: "Send the reply to Priya (Tulasi Clinic)", error: "" },
      ]);
    }
    if (/remind/.test(t)) {
      const id = Math.max(0, ...this.#reminders.map((r) => r.id)) + 1;
      this.#reminders.push({ id, text: text.replace(/^.*?remind me( to)?\s*/i, "") || text });
      return say("Okay, I'll remind you.");
    }
    if (/screen/.test(t)) return say("You're in VS Code with a failing test in hub.test.ts: the token check expects 43 characters.");
    return say(`(Demo) I'd work on: "${text}". Start the real Tiga to get real answers.`);
  }

  async decide(pendingId: string, how: "confirm" | "cancel"): Promise<string | null> {
    await sleep(this.#delayMs / 2);
    return pendingId.startsWith("demo-") ? null : how === "confirm" ? "That request has expired" : null;
  }

  async reminderDone(id: number): Promise<void> {
    this.#reminders = this.#reminders.filter((r) => r.id !== id);
  }
}
