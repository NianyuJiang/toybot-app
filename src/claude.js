// claude.js -- asks Claude what is in a photo, with the official Anthropic SDK.
import Anthropic from '@anthropic-ai/sdk';

export const MODELS = [
  ['claude-opus-5-6', 'Opus 5.6 (best)'],
  ['claude-sonnet-5-6', 'Sonnet 5.6 (half the price)'],
  ['claude-haiku-5-5', 'Haiku 5.5 (cheapest)'],
];

const LOOK = `You help a small home robot that tidies toys from the floor. The picture is 240 x 240 pixels, from the robot's low camera, about 5 cm above the floor.`;

async function call(key, model, jpegB64, prompt, schema, maxTokens) {
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 18000, baseURL: globalThis.TOYBOT_CLAUDE_URL });
  const body = {
    model,
    max_tokens: maxTokens,
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegB64 } },
        { type: 'text', text: prompt },
      ],
    }],
  };
  // If a safety check declines a photo by mistake, another model answers instead (not offered for Haiku).
  const msg = model.includes('haiku')
    ? await client.messages.create(body)
    : await client.beta.messages.create({ ...body, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  if (msg.stop_reason !== 'end_turn') throw new Error(`Claude gave no usable answer (${msg.stop_reason})`);
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

// Auto mode: is the thing in front of the robot a toy, and which box does it go in?
export async function askToy(key, model, jpegB64, cats) {
  const a = await call(key, model, jpegB64,
    `${LOOK}
The robot stopped because its own small model thinks there is a toy near the middle of the picture. That model is often fooled by carpet patterns, shadows and furniture. Before the robot reaches out, check it.
- toy: true only if there really is a loose object on the floor near the middle that a child's toy box is the right place for. Furniture, feet, pets, cables, the toy boxes themselves and bare floor are false.
- category: the box it goes in, one of: ${cats.join(', ')}. Use "others" for a toy that fits none of the rest. If toy is false, use "none".
- confidence: 0 to 100, how sure you are about toy and category together.
- what: two to six words saying what you see.`,
    {
      type: 'object', additionalProperties: false, required: ['toy', 'category', 'confidence', 'what'],
      properties: {
        what: { type: 'string' },
        toy: { type: 'boolean' },
        category: { type: 'string', enum: [...cats, 'none'] },
        confidence: { type: 'integer' },
      },
    }, 2000);
  const none = !a.toy || a.category === 'none';
  return { label: none ? 'none' : a.category, conf: clamp(a.confidence, 0, 100), what: String(a.what).slice(0, 80) };
}

// Photos page: suggest the category and the boxes, for you to check.
export async function suggest(key, model, jpegB64, cats) {
  const a = await call(key, model, jpegB64,
    `${LOOK}
This photo becomes training data for the robot's toy finder. List every toy lying on the floor, also small or partly hidden ones, each with a tight box around it in pixels (x and y = top left corner). Do not list furniture, or toys inside a toy box. An empty list is right when there is no toy.
Categories: ${cats.join(', ')}. Use "others" for a toy that fits none of the rest.`,
    {
      type: 'object', additionalProperties: false, required: ['toys'],
      properties: {
        toys: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['category', 'x', 'y', 'width', 'height'],
            properties: {
              category: { type: 'string', enum: cats },
              x: { type: 'integer' }, y: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' },
            },
          },
        },
      },
    }, 4000);
  return a.toys.map((t) => {
    const x = clamp(t.x, 0, 232), y = clamp(t.y, 0, 232);
    return { cat: t.category, box: { t: 'toy', x, y, w: clamp(t.width, 8, 240 - x), h: clamp(t.height, 8, 240 - y) } };
  });
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, Math.round(Number(v) || 0)));
