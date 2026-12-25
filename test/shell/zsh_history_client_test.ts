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
});
