import { assertEquals, describe, it, path } from "../deps.ts";
import {
  isSocketDirTrusted,
  isSocketTrusted,
} from "../../src/server/socket-trust.ts";

const withSocket = async (
  fn: (socketPath: string, uid: number) => Promise<void>,
): Promise<void> => {
  const tempDir = await Deno.makeTempDir({ prefix: "zeno-socket-trust-" });
  const socketPath = path.join(tempDir, "zeno.sock");
  const listener = Deno.listen({ transport: "unix", path: socketPath });
  try {
    await fn(socketPath, (await Deno.stat(tempDir)).uid!);
  } finally {
    listener.close();
    await Deno.remove(tempDir, { recursive: true });
  }
};

describe("socket trust", () => {
  it("trusts a socket and a directory owned by the current user", async () => {
    await withSocket(async (socketPath) => {
      assertEquals(await isSocketDirTrusted(socketPath), true);
      assertEquals(await isSocketTrusted(socketPath), true);
    });
  });

  it("does not trust a socket owned by another user", async () => {
    await withSocket(async (socketPath, uid) => {
      assertEquals(await isSocketTrusted(socketPath, uid + 1), false);
      // A directory owned by root is trusted, but not a socket.
      assertEquals(await isSocketDirTrusted(socketPath, uid + 1), uid === 0);
    });
  });

  it("does not trust a missing socket or directory", async () => {
    await withSocket(async (socketPath) => {
      const dir = path.dirname(socketPath);
      assertEquals(await isSocketTrusted(path.join(dir, "none")), false);
      assertEquals(
        await isSocketDirTrusted(path.join(dir, "none", "zeno.sock")),
        false,
      );
    });
  });
});
