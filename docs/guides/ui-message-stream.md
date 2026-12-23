# Map run events into a UI message stream

Import the optional adapter from `@cavi-ai/api-client/frameworks/ui-message-stream`.
It converts canonical `RunStreamEvent` values into UI message stream chunks and
does not change `CapabilityClient.streamRun`.

```ts
import { createUiMessageStreamAdapter } from "@cavi-ai/api-client/frameworks/ui-message-stream";

const adapter = createUiMessageStreamAdapter();
await client.streamRun(body, {
  onEvent: (event) => {
    for (const chunk of adapter.push(event)) {
      write(chunk);
    }
  },
});
```

Use one adapter per run. The default message ID comes from the run ID.

`message.delta` becomes `text-delta`. When `run.completed` supplies an `output`
that extends the streamed text, the adapter emits the remaining suffix. With
no prior deltas, it emits the entire output, including an empty string.

Set `bufferText: true` when the provider can revise earlier text. The adapter
then waits for the terminal event and uses its output when available. Live text
chunks are append-only, so a conflicting final snapshot in live mode ends the
UI stream with an error.
