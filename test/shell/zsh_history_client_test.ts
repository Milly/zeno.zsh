import { assertEquals, describe, it, path } from "../deps.ts";
import { hasZsh, REPO_ROOT } from "./zsh_test_utils.ts";

const createStub = async (file: string, name: string): Promise<void> => {
  await Deno.mkdir(path.dirname(file), { recursive: true });
  await Deno.writeTextFile(
    file,
    `#!/bin/sh\nprintf '%s\\n' ${name} "$ZENO_ROOT" "$@"\n`,
  );
  await Deno.chmod(file, 0o755);
};

describe("zeno-history-client", () => {
  for (const viaSymlink of [false, true]) {
    const name = viaSymlink ? "a symbolic link" : "its own path";

    it(`finds its root regardless of the current directory when run by ${name}`, async () => {
      if (!await hasZsh()) {
        return;
      }

      const tempDir = await Deno.realPath(
        await Deno.makeTempDir({ prefix: "zeno-zsh-history-client-" }),
      );

      try {
        const root = path.join(tempDir, "root");
        const other = path.join(tempDir, "other");
        const cwd = path.join(other, "sub");
        await createStub(path.join(root, "bin", "zeno"), "root");
        await createStub(path.join(other, "bin", "zeno"), "other");
        await Deno.mkdir(cwd);

        const client = path.join(root, "bin", "zeno-history-client");
        await Deno.copyFile(
          path.join(REPO_ROOT, "bin", "zeno-history-client"),
          client,
        );
        const link = path.join(tempDir, "link");
        await Deno.symlink(client, link);

        const result = await new Deno.Command("env", {
          args: [
            "-u",
            "ZENO_ROOT",
            "ZENO_DISABLE_SOCK=1",
            viaSymlink ? link : client,
            "a b",
            "c",
          ],
          cwd,
          stdin: "null",
        }).output();

        assertEquals(
          new TextDecoder().decode(result.stdout),
          `root\n${root}\na b\nc\n`,
        );
        assertEquals(result.code, 0);
      } finally {
        await Deno.remove(tempDir, { recursive: true });
      }
    });
  }

  for (const hasSocketPath of [false, true]) {
    const name = hasSocketPath
      ? "starts a server when the caller sets ZENO_SOCK"
      : "does not start a server without ZENO_SOCK";

    it(name, async () => {
      if (!await hasZsh()) {
        return;
      }

      const tempDir = await Deno.realPath(
        await Deno.makeTempDir({ prefix: "zeno-zsh-history-client-" }),
      );

      try {
        const bin = path.join(tempDir, "bin");
        await createStub(path.join(bin, "zeno"), "zeno");
        const server = path.join(bin, "zeno-server");
        await Deno.writeTextFile(
          server,
          `#!/bin/sh\n: >'${path.join(tempDir, "started")}'\n`,
        );
        await Deno.chmod(server, 0o755);
        const client = path.join(bin, "zeno-history-client");
        await Deno.copyFile(
          path.join(REPO_ROOT, "bin", "zeno-history-client"),
          client,
        );

        const result = await new Deno.Command("env", {
          args: [
            ...[
              "ZENO_ROOT",
              "ZENO_SOCK",
              "ZENO_SOCK_DIR",
              "ZENO_SERVER_BIN",
              "ZENO_DISABLE_SOCK",
            ].flatMap((key) => ["-u", key]),
            `XDG_RUNTIME_DIR=${tempDir}`,
            ...(hasSocketPath
              ? [`ZENO_SOCK=${path.join(tempDir, "zeno.sock")}`]
              : []),
            client,
            "arg",
          ],
          stdin: "null",
        }).output();

        // The server is started in the background.
        await new Promise((resolve) => setTimeout(resolve, 300));
        const names = [...Deno.readDirSync(tempDir)].map((e) => e.name).sort();

        assertEquals(names, hasSocketPath ? ["bin", "started"] : ["bin"]);
        assertEquals(
          new TextDecoder().decode(result.stdout),
          `zeno\n${tempDir}\narg\n`,
        );
        assertEquals(result.code, 0);
      } finally {
        await Deno.remove(tempDir, { recursive: true });
      }
    });
  }

  type SocketCase = {
    name: string;
    // Only root can give a file to another user.
    user: "any" | "root" | "non-root";
    listen: boolean;
    prepare?: (socketPath: string) => Promise<string>;
    expected: { reply: boolean; started: boolean; dirMode?: number };
  };
  const otherUid = 12345;
  const rejected = { reply: false, started: false };
  const socketCases: SocketCase[] = [
    {
      name: "uses a socket owned by the current user",
      user: "any",
      listen: true,
      expected: { reply: true, started: false },
    },
    {
      name: "creates a private socket directory",
      user: "any",
      listen: false,
      expected: { reply: false, started: true, dirMode: 0o700 },
    },
    {
      name: "does not start a server on a path owned by another user",
      user: "non-root",
      listen: false,
      prepare: () => Promise.resolve("/dev/null"),
      expected: rejected,
    },
    {
      name: "does not use a socket owned by another user",
      user: "root",
      listen: true,
      prepare: async (socketPath) => {
        await Deno.chown(socketPath, otherUid, null);
        return socketPath;
      },
      expected: rejected,
    },
    {
      name: "does not use a socket in a directory owned by another user",
      user: "root",
      listen: true,
      prepare: async (socketPath) => {
        await Deno.chown(path.dirname(socketPath), otherUid, null);
        return socketPath;
      },
      expected: rejected,
    },
    {
      name: "does not use a socket via a symbolic link owned by another user",
      user: "root",
      listen: true,
      prepare: async (socketPath) => {
        const link = `${path.dirname(socketPath)}-link`;
        await Deno.symlink(path.dirname(socketPath), link);
        await new Deno.Command("chown", {
          args: ["-h", String(otherUid), link],
        }).output();
        return path.join(link, path.basename(socketPath));
      },
      expected: rejected,
    },
  ];

  for (const { name, user, listen, prepare, expected } of socketCases) {
    it(name, async () => {
      if (!await hasZsh()) {
        return;
      }

      const tempDir = await Deno.realPath(
        await Deno.makeTempDir({ prefix: "zeno-zsh-history-client-" }),
      );
      let listener: Deno.Listener | undefined;

      try {
        const isRoot = (await Deno.stat(tempDir)).uid === 0;
        if (user !== "any" && isRoot !== (user === "root")) {
          return;
        }

        await createStub(path.join(tempDir, "bin", "zeno"), "zeno");
        const started = path.join(tempDir, "started");
        const server = path.join(tempDir, "bin", "zeno-server");
        await Deno.writeTextFile(server, `#!/bin/sh\n: >'${started}'\n`);
        await Deno.chmod(server, 0o755);

        const socketDir = path.join(tempDir, "run");
        let socketPath = path.join(socketDir, "zeno.sock");
        if (listen) {
          await Deno.mkdir(socketDir);
          listener = Deno.listen({ transport: "unix", path: socketPath });
          listener.accept().then(async (conn) => {
            await conn.read(new Uint8Array(4096));
            await conn.write(new TextEncoder().encode("reply\n"));
            conn.close();
          }).catch(() => {});
        }
        socketPath = await prepare?.(socketPath) ?? socketPath;

        const result = await new Deno.Command("env", {
          args: [
            "-u",
            "ZENO_DISABLE_SOCK",
            `ZENO_ROOT=${tempDir}`,
            `ZENO_SERVER_BIN=${server}`,
            `ZENO_SOCK=${socketPath}`,
            path.join(REPO_ROOT, "bin", "zeno-history-client"),
            "arg",
          ],
          stdin: "null",
        }).output();

        assertEquals(
          new TextDecoder().decode(result.stdout),
          expected.reply ? "reply\n" : `zeno\n${tempDir}\narg\n`,
        );
        // The server is started in the background.
        await new Promise((resolve) => setTimeout(resolve, 300));
        const names = [...Deno.readDirSync(tempDir)].map((e) => e.name);
        assertEquals(names.includes("started"), expected.started);
        if (expected.dirMode !== undefined) {
          const { mode } = await Deno.stat(socketDir);
          assertEquals(mode! & 0o777, expected.dirMode);
        }
      } finally {
        listener?.close();
        await Deno.remove(tempDir, { recursive: true });
      }
    });
  }
});
