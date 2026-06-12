const test = require("node:test");
const assert = require("node:assert/strict");

const { synthesizeAzureSpeechWav } = require("../../server/generation/azureSpeechSynthesizer");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");

function makeRequest() {
  return {
    synthesisKey: "syn_azure_test",
    text: "今日は練習します。",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  };
}

function makeSpeechConfig(overrides) {
  return {
    key: "test-key",
    region: "japaneast",
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    requestTimeoutMs: 1000,
    retryAttempts: 3,
    maxConcurrency: 2,
    ...(overrides || {})
  };
}

function makeSuccessResponse(buffer, extra) {
  const headersMap = {
    "x-requestid": "azure-request-id-1",
    ...((extra && extra.headers) || {})
  };
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        return headersMap[String(name || "").toLowerCase()] || null;
      }
    },
    arrayBuffer: async () => buffer
  };
}

function makeErrorResponse(status) {
  return {
    ok: false,
    status,
    headers: {
      get() {
        return null;
      }
    },
    arrayBuffer: async () => Buffer.alloc(0)
  };
}

test("successful WAV response returns provider diagnostics", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  const calls = [];

  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return makeSuccessResponse(wav);
  };

  const result = await synthesizeAzureSpeechWav(makeRequest(), {
    speechConfig: makeSpeechConfig(),
    fetchImpl
  });

  assert.equal(result.synthesisKey, "syn_azure_test");
  assert.ok(Buffer.isBuffer(result.wavBuffer));
  assert.equal(result.diagnostics.provider, "azure");
  assert.equal(result.diagnostics.byteLength, wav.length);
  assert.equal(result.diagnostics.providerRequestId, "azure-request-id-1");
  assert.equal(calls.length, 1);
});

test("empty response fails", async () => {
  const fetchImpl = async () => makeSuccessResponse(Buffer.alloc(0));

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig(),
      fetchImpl
    }),
    (error) => error && error.code === "SPEECH_EMPTY_AUDIO"
  );
});

test("malformed WAV fails", async () => {
  const fetchImpl = async () => makeSuccessResponse(Buffer.from([0x00, 0x01, 0x02]));

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig(),
      fetchImpl
    }),
    (error) => error && error.code === "SPEECH_AUDIO_FORMAT_INVALID"
  );
});

test("401 does not retry and maps to auth error", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeErrorResponse(401);
  };

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig(),
      fetchImpl
    }),
    (error) => error && error.code === "SPEECH_AUTH_FAILED"
  );

  assert.equal(calls, 1);
});

test("403 does not retry and maps to auth error", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeErrorResponse(403);
  };

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig(),
      fetchImpl
    }),
    (error) => error && error.code === "SPEECH_AUTH_FAILED"
  );

  assert.equal(calls, 1);
});

test("400 maps to invalid request and does not retry", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeErrorResponse(400);
  };

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig(),
      fetchImpl
    }),
    (error) => error && error.code === "SPEECH_INVALID_REQUEST"
  );

  assert.equal(calls, 1);
});

test("429 retries then succeeds", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  let calls = 0;
  const sleeps = [];

  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) {
      return makeErrorResponse(429);
    }
    return makeSuccessResponse(wav);
  };

  const result = await synthesizeAzureSpeechWav(makeRequest(), {
    speechConfig: makeSpeechConfig({ retryAttempts: 3 }),
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    }
  });

  assert.equal(result.diagnostics.retryCount, 2);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1500]);
});

test("500 retries then succeeds", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  let calls = 0;

  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return makeErrorResponse(500);
    }
    return makeSuccessResponse(wav);
  };

  const result = await synthesizeAzureSpeechWav(makeRequest(), {
    speechConfig: makeSpeechConfig({ retryAttempts: 3 }),
    fetchImpl,
    sleep: async () => {}
  });

  assert.equal(calls, 2);
  assert.equal(result.diagnostics.retryCount, 1);
});

test("timeout maps clearly", async () => {
  const fetchImpl = async (_url, options) => {
    const error = new Error("aborted");
    error.name = "AbortError";
    if (options && options.signal) {
      throw error;
    }
    throw error;
  };

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig({ requestTimeoutMs: 1 }),
      fetchImpl
    }),
    (error) => error && error.code === "SPEECH_PROVIDER_TIMEOUT"
  );
});

test("network failure retries if configured", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  let calls = 0;

  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) {
      throw new Error("network down");
    }
    return makeSuccessResponse(wav);
  };

  const result = await synthesizeAzureSpeechWav(makeRequest(), {
    speechConfig: makeSpeechConfig({ retryAttempts: 3 }),
    fetchImpl,
    sleep: async () => {}
  });

  assert.equal(calls, 3);
  assert.equal(result.diagnostics.retryCount, 2);
});

test("retries stop after max attempts", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeErrorResponse(503);
  };

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig({ retryAttempts: 2 }),
      fetchImpl,
      sleep: async () => {}
    }),
    (error) => error && error.code === "SPEECH_PROVIDER_UNAVAILABLE"
  );

  assert.equal(calls, 2);
});

test("error message does not include secret key", async () => {
  const key = "SUPER_SECRET_KEY";
  const fetchImpl = async () => makeErrorResponse(401);

  await assert.rejects(
    () => synthesizeAzureSpeechWav(makeRequest(), {
      speechConfig: makeSpeechConfig({ key }),
      fetchImpl
    }),
    (error) => {
      assert.equal(String(error.message).includes(key), false);
      return error && error.code === "SPEECH_AUTH_FAILED";
    }
  );
});

test("request headers and body are sent correctly", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  const calls = [];

  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return makeSuccessResponse(wav);
  };

  await synthesizeAzureSpeechWav(makeRequest(), {
    speechConfig: makeSpeechConfig(),
    fetchImpl
  });

  assert.equal(calls.length, 1);
  const req = calls[0].options;
  assert.equal(req.headers["Content-Type"], "application/ssml+xml");
  assert.equal(req.headers["X-Microsoft-OutputFormat"], "riff-24khz-16bit-mono-pcm");
  assert.equal(typeof req.body, "string");
  assert.ok(req.body.includes("<speak"));
});

test("provider diagnostics report effective per-request voice locale and output format", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  const customConfig = makeSpeechConfig({
    voice: "ja-JP-AoiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const fetchImpl = async () => makeSuccessResponse(wav);

  const result = await synthesizeAzureSpeechWav(makeRequest(), {
    speechConfig: customConfig,
    fetchImpl
  });

  assert.equal(result.diagnostics.voice, makeRequest().voice);
  assert.equal(result.diagnostics.locale, makeRequest().locale);
  assert.equal(result.diagnostics.outputFormat, makeRequest().outputFormat);
});

test("per-request narrator English voice is preserved over global Azure voice", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  const calls = [];

  const fetchImpl = async (_url, options) => {
    calls.push(options);
    return makeSuccessResponse(wav);
  };

  const result = await synthesizeAzureSpeechWav(
    {
      synthesisKey: "syn_narrator_en",
      text: "Now repeat after me.",
      synthesisSpeed: 1,
      voice: "en-US-JennyNeural",
      locale: "en-US",
      outputFormat: "riff-24khz-16bit-mono-pcm"
    },
    {
      speechConfig: makeSpeechConfig({
        voice: "ja-JP-NanamiNeural",
        locale: "ja-JP",
        outputFormat: "riff-24khz-16bit-mono-pcm"
      }),
      fetchImpl
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["X-Microsoft-OutputFormat"], "riff-24khz-16bit-mono-pcm");
  assert.ok(calls[0].body.includes("en-US-JennyNeural"));
  assert.equal(result.diagnostics.voice, "en-US-JennyNeural");
  assert.equal(result.diagnostics.locale, "en-US");
});

test("per-request Japanese role voices remain distinct across requests", async () => {
  const wav = synthesizeMockSpeechWav(makeRequest()).wavBuffer;
  const ssmlBodies = [];

  const fetchImpl = async (_url, options) => {
    ssmlBodies.push(String(options.body || ""));
    return makeSuccessResponse(wav);
  };

  const sharedConfig = makeSpeechConfig({
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const male = await synthesizeAzureSpeechWav(
    {
      synthesisKey: "syn_male_ja",
      text: "週末は何するの",
      synthesisSpeed: 0.95,
      voice: "ja-JP-KeitaNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm"
    },
    { speechConfig: sharedConfig, fetchImpl }
  );

  const female = await synthesizeAzureSpeechWav(
    {
      synthesisKey: "syn_female_ja",
      text: "土曜は友達と会うよ",
      synthesisSpeed: 0.95,
      voice: "ja-JP-NanamiNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm"
    },
    { speechConfig: sharedConfig, fetchImpl }
  );

  assert.equal(ssmlBodies.length, 2);
  assert.ok(ssmlBodies[0].includes("ja-JP-KeitaNeural"));
  assert.ok(ssmlBodies[1].includes("ja-JP-NanamiNeural"));
  assert.equal(male.diagnostics.voice, "ja-JP-KeitaNeural");
  assert.equal(female.diagnostics.voice, "ja-JP-NanamiNeural");
});
