import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RuntimeRunStartBody } from "../../../core/runtime/run.js";
import { PiRpcClient } from "../../../providers/pi/client.js";
import { createFakePi } from "./fake-pi.js";

type Transcript = {
  name: string;
  body: RuntimeRunStartBody;
  args: string[];
  disposition: "started" | "handled";
  records: unknown[];
  run: Record<string, unknown>;
};

// The same transcripts drive python/tests/test_pi.py, keeping both clients' mapping identical.
const transcripts = JSON.parse(readFileSync("python/tests/pi-cases.json", "utf8")) as Transcript[];

describe("shared Python and TypeScript Pi transcripts", () => {
  for (const transcript of transcripts) {
    it(transcript.name, async () => {
      const pi = createFakePi({
        sessionIds: ["pi-session-1"],
        onPrompt: (child, command) => {
          child.respond(command, { disposition: transcript.disposition });
          for (const record of transcript.records) child.send(record);
        },
      });
      const client = new PiRpcClient({ cwd: "/repo", spawnImpl: pi.spawnImpl });
      await expect(client.startRun(transcript.body)).resolves.toEqual(transcript.run);
      expect(pi.spawns[0]?.args).toEqual(transcript.args);
      expect(pi.children[0]?.commands.map((command) => command.type)).toEqual(["get_state", "prompt"]);
    });
  }
});
