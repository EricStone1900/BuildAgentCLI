export function sse(events) {
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

export function messageEvents(message) {
  const { content, stop_reason, stop_sequence = null, usage, ...metadata } = message;
  const blocks = content.flatMap((block, index) => {
    const start = { ...block };
    const deltas = [];
    if (block.type === "text") {
      start.text = "";
      deltas.push({ type: "text_delta", text: block.text });
    } else if (block.type === "thinking") {
      start.thinking = "";
      start.signature = "";
      deltas.push({ type: "thinking_delta", thinking: block.thinking });
      deltas.push({ type: "signature_delta", signature: block.signature });
    } else if (block.type === "tool_use") {
      start.input = {};
      const json = JSON.stringify(block.input);
      const split = Math.ceil(json.length / 2);
      for (const partial_json of [json.slice(0, split), json.slice(split)]) {
        if (partial_json) deltas.push({ type: "input_json_delta", partial_json });
      }
    }
    return [
      { type: "content_block_start", index, content_block: start },
      ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
      { type: "content_block_stop", index },
    ];
  });
  return [
    {
      type: "message_start",
      message: { ...metadata, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 } },
    },
    ...blocks,
    { type: "message_delta", delta: { stop_reason, stop_sequence }, usage },
    { type: "message_stop" },
  ];
}
