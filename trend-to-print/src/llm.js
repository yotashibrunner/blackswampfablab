// One LLM call path for the scorer:
//   1. LOCAL_LLM_URL  - any OpenAI-compatible server (Ollama, LM Studio, llama.cpp) - reachable from where this runs
//   2. ANTHROPIC_API_KEY - Claude
//   3. null -> callers fall back to the heuristic
// The PC-side trend-radar normally does local scoring and posts results back (see /api/ingest/scores).
export function llmAvailable() { return Boolean(process.env.LOCAL_LLM_URL || process.env.ANTHROPIC_API_KEY); }

export function parseJson(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
  const a = t.indexOf('['), o = t.indexOf('{');
  const start = a >= 0 && (o < 0 || a < o) ? a : o;
  if (start < 0) throw new Error('no JSON in model reply');
  const end = Math.max(t.lastIndexOf(']'), t.lastIndexOf('}'));
  return JSON.parse(t.slice(start, end + 1));
}

export async function chatJson({ system, user, maxTokens = 2500 }) {
  if (process.env.LOCAL_LLM_URL) {
    const base = process.env.LOCAL_LLM_URL.replace(/\/$/, '');
    const model = process.env.LOCAL_LLM_MODEL || 'qwen3:14b';
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(240_000),
      body: JSON.stringify({ model, temperature: 0.2, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`local LLM ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
    return { data: parseJson(j.choices?.[0]?.message?.content), scorer: `local:${model}` };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(120_000),
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] })
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`Claude ${r.status}: ${j.error?.message || ''}`);
    return { data: parseJson((j.content || []).map(c => c.text || '').join('')), scorer: `claude:${model}` };
  }
  return null;
}
