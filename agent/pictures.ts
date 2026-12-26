// Pictures a phone made, saved on the PC. They come over HTTP because a WebSocket message is limited to a few KB.
// The phone only sends the picture: what the file is called and where it goes is decided here.

import type { IncomingMessage } from "node:http";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Hub } from "./hub.ts";
import { createLogger, errorMessage } from "./log.ts";

const log = createLogger("pictures");

/** A recap is a few hundred KB. */
export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;
export const PICTURES_FOLDER = "DeskDeck";
/** Saves of one stream before it says no. */
const MAX_COPIES = 99;

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const END = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

/** A whole PNG and nothing else: it starts as one, its first part is the header, and nothing follows its end. */
export function isPng(data: Buffer): boolean {
  return (
    data.length > SIGNATURE.length + END.length &&
    data.subarray(0, 8).equals(SIGNATURE) &&
    data.toString("latin1", 12, 16) === "IHDR" &&
    data.subarray(-END.length).equals(END)
  );
}

/** Saves a picture as "Stream 2026-12-23.png", with a number when that is taken. Returns the name. */
export async function savePicture(picturesDir: string, day: Date, png: Buffer): Promise<string> {
  const dir = join(picturesDir, PICTURES_FOLDER);
  const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  try {
    await mkdir(dir, { recursive: true });
    for (let n = 1; n <= MAX_COPIES; n++) {
      const name = `Stream ${date}${n > 1 ? ` ${n}` : ""}.png`;
      const path = join(dir, name);
      try {
        // "wx" never writes over a file that is there.
        await writeFile(path, png, { flag: "wx" });
        log.info(`saved ${path}`);
        return name;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
          await rm(path, { force: true }).catch(() => {});
          throw err;
        }
        // Saving the same picture twice doesn't need two files.
        if (await readFile(path).then((there) => there.equals(png), () => false)) return name;
      }
    }
  } catch (err) {
    log.warn(`could not save in ${dir}: ${errorMessage(err)}`);
    throw new Error("The PC couldn't save in the Pictures folder. Check that apps may write there");
  }
  throw new Error(`There are ${MAX_COPIES} pictures of that day already. Delete some in Pictures > DeskDeck`);
}

export interface PictureAnswer {
  status: number;
  /** The file's name, or what went wrong. */
  text: string;
}

const no = (status: number, text: string): PictureAnswer => ({ status, text });

/** Another website open on the phone has no business here, even if it knew the pairing code. */
function fromElsewhere(req: IncomingMessage): boolean {
  const { origin, host } = req.headers;
  if (!origin) return false;
  try {
    return new URL(origin).host !== host?.toLowerCase();
  } catch {
    return true;
  }
}

/** Takes one PNG from a paired phone. Everything that can be refused is refused before the body is read. */
export async function receivePicture(req: IncomingMessage, hub: Pick<Hub, "authorize">, save: (png: Buffer) => Promise<string>): Promise<PictureAnswer> {
  if (fromElsewhere(req)) return no(403, "Cross-site request refused");
  const pass = hub.authorize(req);
  if (pass === "blocked") return no(429, "Too many wrong pairing codes. Try again later.");
  if (pass === "wrong") return no(401, "This phone is not paired. Scan the QR code again.");
  if (req.headers["content-type"] !== "image/png") return no(415, "Only PNG pictures can be saved");
  const tooBig = no(413, "That picture is too big to save");
  if (Number(req.headers["content-length"] ?? 0) > MAX_PICTURE_BYTES) return tooBig;

  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving the loop early must not hang up before the answer is out.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_PICTURE_BYTES) return tooBig;
    chunks.push(chunk);
  }
  const png = Buffer.concat(chunks);
  if (!isPng(png)) return no(400, "That is not a PNG picture");
  try {
    return { status: 200, text: await save(png) };
  } catch (err) {
    return no(500, errorMessage(err));
  }
}
