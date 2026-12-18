// Auto: decides between the game and the camera from what CS2 says, and from nothing else.
// It only ever moves between those two. Starting, BRB and Ending are yours to enter and leave.

import type { ShowView } from "../../shared/deck.ts";
import type { Cs2State } from "../../shared/protocol.ts";

/** Into the game fast; back to the camera slower, so a loading screen doesn't flicker. */
export const TO_GAME_MS = 800;
export const TO_CAMERA_MS = 4000;

export interface DirectorInput {
  now: number;
  auto: boolean;
  view: ShowView | null;
  cameraOn: boolean;
  cs2: Cs2State["status"];
}

/** What Auto wants on screen right now, before any waiting. */
export function wantedView(cs2: Cs2State["status"], cameraOn: boolean): ShowView {
  return cs2 === "match" || !cameraOn ? "game" : "camera";
}

export class Director {
  #wanted: ShowView | null = null;
  #since = 0;

  /** The view to switch to now, or null to leave things as they are. */
  decide({ now, auto, view, cameraOn, cs2 }: DirectorInput): ShowView | null {
    const playing = view === "game" || view === "clean" || view === "camera";
    if (!auto || !playing) {
      this.#wanted = null;
      return null;
    }
    const want = wantedView(cs2, cameraOn);
    if (want === view || (want === "game" && view === "clean")) {
      this.#wanted = null;
      return null;
    }
    if (this.#wanted !== want) {
      this.#wanted = want;
      this.#since = now;
    }
    return now - this.#since >= (want === "game" ? TO_GAME_MS : TO_CAMERA_MS) ? want : null;
  }
}

export function autoReason(cs2: Cs2State, cameraOn: boolean): string {
  if (cs2.status === "match") return cs2.map ? `In a match on ${cs2.map}` : "In a match";
  if (!cameraOn) return "Camera is off, so the game stays up";
  if (cs2.status === "menu") return "In the CS2 menu";
  return cs2.linked ? "CS2 isn't running" : "Waiting for CS2";
}
