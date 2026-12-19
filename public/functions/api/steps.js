async function sha256Hex(input) {
  const buf = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function onRequestPost(context) {
  const { request, env, waitUntil } = context;

  if (!env.GEMINI_API_KEY) {
    return new Response(
      JSON.stringify({ error: "Missing GEMINI_API_KEY secret in Cloudflare Pages settings." }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  try {
    const body = await request.json();
    const category = String(body.category || "").trim();
    const year = String(body.year || "").trim();
    const make = String(body.make || "").trim();
    const model = String(body.model || "").trim();
    const cause = String(body.cause || "").trim();

    if (!cause) {
      return new Response(
        JSON.stringify({ error: "Cause is required to generate repair steps." }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const cacheKeyInput = JSON.stringify({
      v: 1,
      category: category.toLowerCase(),
      year: year.toLowerCase(),
      make: make.toLowerCase(),
      model: model.toLowerCase(),
      cause: cause.toLowerCase().replace(/\s+/g, " ")
    });
    const cacheKey = new Request(`https://cache.gotitfixed.local/steps/${await sha256Hex(cacheKeyInput)}`);
    const cache = caches.default;
    const cachedRes = await cache.match(cacheKey);
    if (cachedRes) {
      const cachedData = await cachedRes.json();
      return new Response(JSON.stringify({ ...cachedData, _cached: true }), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Cache": "HIT" }
      });
    }

    const prompt = `You are a master mechanic for GotItFixed.com.
Provide a clear, practical step-by-step DIY repair guide.
Equipment: ${year} ${make} ${model} (${category})
Fault / Cause: ${cause}

Return ONLY valid JSON (no markdown fences) with this exact structure:
{
  "estimatedTime": "e.g. 30-45 minutes",
  "tools": ["Tool 1", "Tool 2"],
  "safetyNote": "Key safety warning",
  "steps": ["Step 1", "Step 2", "Step 3", "Step 4"]
}`;

    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

    const aiRes = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: "application/json"
        }
      })
    });

    if (!aiRes.ok) {
      const errText = await aiRes.text();
      return new Response(
        JSON.stringify({ error: `Gemini API error (${aiRes.status}): ${errText}` }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    const aiData = await aiRes.json();
    const rawText = aiData?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    const parsed = JSON.parse(cleaned);

    const cachePayload = new Response(JSON.stringify(parsed), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=86400"
      }
    });
    if (waitUntil) waitUntil(cache.put(cacheKey, cachePayload));

    return new Response(JSON.stringify({ ...parsed, _cached: false }), {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Cache": "MISS" }
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err.message || "Unexpected server error." }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
