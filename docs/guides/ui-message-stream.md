# Map run events into a UI message stream

Import the optional adapter from `@cavi-ai/api-client/frameworks/ui-message-stream`.
It converts canonical `RunStreamEvent` values into UI message stream chunks and
does not change `CapabilityClient.streamRun`.

```ts
import { createUiMessageStreamAdapter } from "@cavi-ai/api-client/frameworks/ui-message-stream";

const adapter = createUiMessageStreamAdapter({ messageId: "msg_1" });
await client.streamRun(body, {
  onEvent: (event) => {
    for (const chunk of adapter.push(event)) {
      write(chunk);
    }
  },
});
```

`message.delta` becomes `text-delta`. `run.completed`, `run.failed`, and
`run.cancelled` close the text block and emit `finish`. If a completed event
carries an explicit `output` and no deltas arrived, the adapter emits that
snapshot, including an empty string.
