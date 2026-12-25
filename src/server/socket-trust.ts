import { path } from "../deps.ts";

let effectiveUid: Promise<number> | undefined;

// Deno.uid() requires --allow-sys and returns the real user ID.
const getEffectiveUid = (): Promise<number> =>
  effectiveUid ??= (async () => {
    const { success, stdout } = await new Deno.Command("id", {
      args: ["-u"],
      stderr: "null",
    }).output();
    const text = new TextDecoder().decode(stdout).trim();
    if (!success || !/^\d+$/.test(text)) {
      throw new Error("failed to get the effective user ID");
    }
    return Number(text);
  })();

/**
 * Check that no other user can replace the socket.
 * The owner of a symbolic link to the directory could redirect it, so both the
 * link and its target are checked.
 */
export const isSocketDirTrusted = async (
  socketPath: string,
  uid?: number,
): Promise<boolean> => {
  const dir = path.dirname(socketPath);
  try {
    const owner = uid ?? await getEffectiveUid();
    const entries = [await Deno.lstat(dir), await Deno.stat(dir)];
    return entries.every((entry) => entry.uid === 0 || entry.uid === owner);
  } catch {
    return false;
  }
};

/** Check that the socket was created by the current user. */
export const isSocketTrusted = async (
  socketPath: string,
  uid?: number,
): Promise<boolean> => {
  try {
    const owner = uid ?? await getEffectiveUid();
    return (await Deno.stat(socketPath)).uid === owner &&
      await isSocketDirTrusted(socketPath, owner);
  } catch {
    return false;
  }
};
