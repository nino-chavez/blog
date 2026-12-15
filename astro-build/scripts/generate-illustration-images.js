#!/usr/bin/env node
/**
 * Generate custom blog feature images using OpenRouter (GPT-5 Image)
 * Hand-drawn illustration aesthetic with distinctive visual identity
 *
 * Style Philosophy:
 * - Line-drawn illustrations with personality
 * - Warm, inviting but professional
 * - Each image tells a micro-story
 * - Distinctive and recognizable brand aesthetic
 *
 * Pipeline: concept (CONCEPT_QA_MODEL) → render (IMAGE_MODEL, retried)
 *           → sharp 1200x675 WebP → QA gate (size, dimensions, white edge
 *           strips, then the vision judge) → frontmatter update
 *
 * The scene decides what is drawn. The category style sets only the line,
 * colour, background and small background accents, and the judge is told
 * which accents those are.
 *
 * State: a post is "done" when public/images/generated/<slug>.webp exists.
 * Only an image that passed the QA gate is written there. No side-state file.
 * Explicitly named files always regenerate; --force regenerates everything.
 */

import OpenAI from 'openai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { findBlankEdges, describeStrips } from './blank-edges.mjs';

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
if (!OPENROUTER_API_KEY) {
  console.error('Error: OPENROUTER_API_KEY environment variable required');
  process.exit(1);
}

// The render model is the whole bill. Measured on this account over the 16 days
// to 2026-08-15: openai/gpt-5-image cost $0.2326 per image across 51 requests,
// google/gemini-2.5-flash-image $0.0432 across 18. The gap is token count, not
// rate — 6,947 output tokens per image against 1,460.
//
// Lifetime spend on the blog-images key when this was written: $85.77, read
// off OpenRouter's key page because the script itself recorded nothing.
//
// OpenRouter lists google/gemini-2.5-flash-image as expiring on 2027-03-15.
// Override per run:  IMAGE_MODEL=openai/gpt-5.4-image-2 node scripts/...
// (about $0.23 per image, 2026-12-15)
const IMAGE_MODEL = process.env.IMAGE_MODEL || 'google/gemini-2.5-flash-image';

// Writes the concept, rewrites a rejected one, and judges the finished image, so
// it must accept images. When OpenRouter retires a model, all three calls return
// 404. OpenRouter's model list is not proof that a model answers: send it one real
// call before changing this. Override per run the same way as IMAGE_MODEL.
const CONCEPT_QA_MODEL = process.env.CONCEPT_QA_MODEL || 'anthropic/claude-haiku-5.5';

// The model reasons before it answers, and that reasoning counts against
// max_tokens. At 300 the judge sometimes spent all of it and returned nothing.
// Keep the reasoning: without it the judge rejected a correct image 4 times in 4.
const CONCEPT_QA_MAX_TOKENS = 2000;

// Nothing recorded what an image cost, so no savings claim about this script
// was falsifiable — including the one that motivated switching models. Every
// call now asks OpenRouter to return its own cost and adds it here.
const ledger = {
  calls: [],
  add(model, usage) {
    const cost = Number(usage?.cost ?? 0);
    this.calls.push({ model, cost, tokens: usage?.completion_tokens ?? 0 });
    return cost;
  },
  total() { return this.calls.reduce((a, c) => a + c.cost, 0); },
  byModel() {
    const m = {};
    for (const c of this.calls) {
      m[c.model] = m[c.model] || { cost: 0, calls: 0, tokens: 0 };
      m[c.model].cost += c.cost; m[c.model].calls += 1; m[c.model].tokens += c.tokens;
    }
    return m;
  },
  report() {
    if (!this.calls.length) return;
    console.log('\n💵 Cost this run:');
    for (const [model, v] of Object.entries(this.byModel()).sort((a, b) => b[1].cost - a[1].cost)) {
      console.log(`   $${v.cost.toFixed(4).padStart(8)}  ${String(v.calls).padStart(3)} call(s)  ${String(v.tokens).padStart(6)} out-tok  ${model}`);
    }
    console.log(`   $${this.total().toFixed(4).padStart(8)}  total`);
  }
};

// Parse --dir flag (blog or whitepapers, defaults to blog)
const args = process.argv.slice(2);
const dirFlagIndex = args.findIndex(a => a === '--dir');
const CONTENT_TYPE = dirFlagIndex !== -1 && args[dirFlagIndex + 1]
  ? args[dirFlagIndex + 1]
  : 'blog';

if (!['blog', 'whitepapers', 'presentations', 'tutorials', 'counterpoints'].includes(CONTENT_TYPE)) {
  console.error('Error: --dir must be "blog", "whitepapers", "presentations", "tutorials", or "counterpoints"');
  process.exit(1);
}

const BASE_DIR = process.cwd(); // Works both locally and in GitHub Actions
const CONTENT_DIR = `${BASE_DIR}/src/content/${CONTENT_TYPE}`;
const OUTPUT_DIR = `${BASE_DIR}/public/images/generated`;

// Target dimensions for blog feature images (16:9 aspect ratio)
const TARGET_WIDTH = 1200;
const TARGET_HEIGHT = 675;
const WEBP_QUALITY = 85;

// Initialize OpenRouter client (OpenAI-compatible)
const openrouter = new OpenAI({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: OPENROUTER_API_KEY,
  defaultHeaders: {
    'HTTP-Referer': 'https://blog.ninochavez.co',
    'X-Title': 'Signal Dispatch Blog'
  }
});

// Category styles set the look only: background, line colour, drawing manner,
// small background accents and mood. They name no subjects. Until 2026-12-15
// each one also listed objects to draw ("robots with personality, geometric
// brain patterns", "lighthouses", "shopping carts with wings"). The renderer
// drew them into scenes that never asked for them, and the vision check then
// rejected the mismatch: in AI & Automation a plain scene lost all three
// attempts on 2026-10-14 and again on 2026-12-15, while the same scene rewritten
// to name the style's look passed on its first render.
//
// The accents are passed to the vision check as allowed, so keep each one small,
// abstract and in the background: lines, nodes, dots, glows. A thing that could
// be read as a subject belongs in the scene, not here.
const ILLUSTRATION_STYLES = {
  'AI & Automation': {
    background: 'Deep navy to midnight gradient (#0a1628 to #162447)',
    lineColor: 'Electric cyan lines (#00d9ff) with soft white accents',
    style: 'Technical blueprint linework drawn with an organic, flowing hand',
    accents: 'faint flowing connection lines and a few small glowing nodes',
    personality: 'Curious and forward-looking'
  },
  'Reflection': {
    background: 'Warm charcoal to soft brown gradient (#2d2d2d to #3d3428)',
    lineColor: 'Golden amber lines (#e8b86d) with cream highlights',
    style: 'Loose, contemplative sketching, like journal marginalia',
    accents: 'a soft warm glow and a few loose pencil strokes',
    personality: 'Introspective and warm'
  },
  'Leadership': {
    background: 'Rich charcoal (#1a1a2e) with subtle purple undertones',
    lineColor: 'Warm gold (#c9a227) with silver accent lines',
    style: 'Confident architectural linework, strong but not rigid',
    accents: 'faint construction guide lines and a soft gold highlight',
    personality: 'Assured and approachable'
  },
  'Commerce': {
    background: 'Dark slate with teal undertones (#0d1f22 to #1a3a3a)',
    lineColor: 'Bright teal (#2dd4bf) with orange accents (#f97316)',
    style: 'Clean, precise isometric linework',
    accents: 'a few thin flowing lines and small orange highlight dots',
    personality: 'Strategic and energetic'
  },
  'Meta': {
    background: 'Deep purple-black gradient (#1a0a2e to #2d1b4e)',
    lineColor: 'Soft violet (#a78bfa) with pink highlights (#f472b6)',
    style: 'Playful, precise linework with crisp perspective',
    accents: 'a few faint concentric outlines and small pink highlights',
    personality: 'Intellectually playful'
  },
  'Systems Thinking': {
    background: 'Dark blue-grey (#1e293b to #334155)',
    lineColor: 'Sky blue (#38bdf8) with green data accents (#4ade80)',
    style: 'Elegant diagrammatic linework that still feels organic',
    accents: 'faint branching lines and a few small green nodes',
    personality: 'Pattern-seeking and calm'
  },
  'Consulting': {
    background: 'Professional charcoal (#262626) with warm undertones',
    lineColor: 'Warm white (#f5f5f4) with copper accents (#f59e0b)',
    style: 'Energetic whiteboard-marker sketching',
    accents: 'a few loose marker strokes and small copper highlights',
    personality: 'Energetic and practical'
  },
  'Field Notes': {
    background: 'Kraft paper texture effect (#2a2520 to #3d3630)',
    lineColor: 'Pencil graphite grey (#94a3b8) with small red marks (#ef4444)',
    style: 'Observational field-journal pencil sketching',
    accents: 'faint dotted route lines and a few small red circle marks',
    personality: 'Curious and observant'
  },
  'Photography': {
    background: 'Deep black with subtle blue (#0a0a0a to #0f172a)',
    lineColor: 'Bright white (#ffffff) with film-strip amber (#fbbf24)',
    style: 'Crisp, high-contrast linework with a viewfinder\'s precision',
    accents: 'faint composition grid lines and a soft amber light leak',
    personality: 'Attentive and quietly dramatic'
  },
  'Counterpoints': {
    background: 'Deep charcoal with cool teal undertones (#0d1a1a to #1a2f2f)',
    lineColor: 'Sharp teal lines (#0d9488) with cool white accents (#e2e8f0)',
    style: 'Analytical linework with visible tension and balance',
    accents: 'faint balance lines and a few sharp teal highlights',
    personality: 'Rigorous, adversarial but fair'
  },
  'default': {
    background: 'Rich charcoal gradient (#1f1f1f to #2d2d2d)',
    lineColor: 'Warm white (#e5e5e5) with teal accents (#14b8a6)',
    style: 'Clean editorial linework, professional but with character',
    accents: 'a few small teal highlight strokes',
    personality: 'Thoughtful and professional'
  }
};

// The other half of the split: a scene names objects and their arrangement and
// leaves the look to the style. On 2026-12-15 a written scene asked for "soft
// morning side light", "a pale wooden desk" and "a cream envelope". The judge
// rejected the first render because a dark style cannot show morning light, and
// the render that passed was a light picture inside a navy frame.
const SCENE_LEAVES_LOOK_TO_STYLE = (style) =>
  `Name objects and their arrangement only. Do not set colours, lighting, time of day, materials' colours or the background: the house style draws everything as ${style.lineColor} on ${style.background}.`;

// Extract frontmatter from MDX file
function extractFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;

  const frontmatter = {};
  const lines = match[1].split('\n');

  for (const line of lines) {
    if (line.match(/^\s+-\s/)) continue;
    const keyMatch = line.match(/^(\w+):\s*(.*)$/);
    if (keyMatch) {
      let value = keyMatch[2].trim();
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      }
      if (value.startsWith("'") && value.endsWith("'")) {
        value = value.slice(1, -1);
      }
      frontmatter[keyMatch[1]] = value;
    }
  }

  return frontmatter;
}

// Extract clean post body text from MDX content
function extractPostBody(content) {
  // Strip frontmatter
  let body = content.replace(/^---\n[\s\S]*?\n---/, '');

  // Strip MDX import statements
  body = body.replace(/^import\s+.*$/gm, '');

  // Strip MDX component tags (self-closing and paired)
  body = body.replace(/<\/?[A-Z][A-Za-z]*[^>]*>/g, '');

  // Collapse multiple blank lines
  body = body.replace(/\n{3,}/g, '\n\n');

  return body.trim().substring(0, 3000);
}

// Get category style or default
function getCategoryStyle(category) {
  if (!category) return ILLUSTRATION_STYLES.default;

  for (const [key, style] of Object.entries(ILLUSTRATION_STYLES)) {
    if (category.toLowerCase().includes(key.toLowerCase()) ||
        key.toLowerCase().includes(category.toLowerCase())) {
      return style;
    }
  }
  return ILLUSTRATION_STYLES.default;
}

// Generate unique visual concept from title
function extractVisualConcept(title) {
  // Map common themes to visual metaphors
  const conceptMap = {
    // AI & Tech concepts
    'ai': 'friendly robot assistant',
    'agent': 'autonomous helper character',
    'automation': 'self-moving gears and cogs',
    'machine': 'elegant mechanical creature',
    'algorithm': 'flowing decision tree',
    'neural': 'interconnected constellation',
    'model': 'architectural blueprint',
    'prompt': 'conversation bubbles',
    'llm': 'vast library with glowing books',
    'chatgpt': 'friendly dialogue illustration',
    'claude': 'thoughtful assistant character',

    // Strategy concepts
    'strategy': 'chess pieces in motion',
    'plan': 'roadmap with milestones',
    'framework': 'scaffolding being built',
    'architecture': 'elegant building cross-section',
    'design': 'drafting tools and sketches',
    'system': 'interconnected modules',

    // Human concepts
    'team': 'figures working together',
    'leadership': 'guide with lantern',
    'mentor': 'wise figure sharing knowledge',
    'growth': 'seedling becoming tree',
    'learning': 'books sprouting ideas',
    'career': 'winding path upward',
    'burnout': 'flame dimming but not out',
    'balance': 'tightrope walker',

    // Work concepts
    'consulting': 'whiteboard full of ideas',
    'meeting': 'heads coming together',
    'deadline': 'clock with wings',
    'project': 'construction crane building',
    'code': 'elegant flowing script',
    'build': 'hands assembling blocks',
    'ship': 'rocket preparing for launch',
    'deploy': 'paper airplane taking flight',

    // Commerce concepts
    'commerce': 'shop window with magic',
    'storefront': 'welcoming doorway with light',
    'customer': 'two figures exchanging',
    'market': 'bustling bazaar from above',
    'product': 'gift box being opened',
    'checkout': 'smooth flowing transaction',

    // Meta concepts
    'writing': 'pen leaving trail of stars',
    'blog': 'typewriter with wings',
    'voice': 'sound waves becoming shapes',
    'story': 'open book with world inside',
    'reflection': 'figure looking in mirror',
    'philosophy': 'thinker surrounded by symbols'
  };

  const titleLower = title.toLowerCase();
  for (const [keyword, concept] of Object.entries(conceptMap)) {
    if (titleLower.includes(keyword)) {
      return concept;
    }
  }

  return 'abstract symbols representing the core idea';
}

// Use LLM to generate a content-aware visual concept from the full post
async function generateVisualConcept(title, excerpt, category, postBody) {
  // Until 2026-12-15 the category style listed subjects of its own (robots,
  // circuitry), so an abstract concept — "a soap bubble", "a pristine marble" —
  // came back with them drawn in and the QA judge rejected the mismatch, three
  // times, at full render cost each. Measured 2026-08-16: four posts attempted,
  // three failed that way, $0.51 spent for one usable image. The style now adds
  // only small accents (see ILLUSTRATION_STYLES).
  //
  // A human can still pin a concrete, renderable concept and skip the guessing:
  //   VISUAL_CONCEPT="a heavy vault door standing intact while pipes burst"
  if (process.env.VISUAL_CONCEPT) {
    console.log(`              📌 Concept pinned via VISUAL_CONCEPT`);
    return process.env.VISUAL_CONCEPT;
  }
  const style = getCategoryStyle(category);
  try {
    const response = await openrouter.chat.completions.create({
      model: CONCEPT_QA_MODEL,
      usage: { include: true },
      messages: [
        {
          role: 'user',
          content: `You are a visual concept designer for a professional blog called Signal Dispatch. Read the following blog post and propose a single, specific visual scene that captures the post's core argument or tension.

TITLE: ${title}
CATEGORY: ${category || 'general'}
EXCERPT: ${excerpt || ''}

POST BODY:
${postBody}

INSTRUCTIONS:
- Identify the post's central argument, tension, or insight
- Propose ONE specific visual scene (not a generic metaphor) that illustrates it
- The scene should be concrete enough for an illustrator to draw
- 2-3 sentences maximum
- Avoid cliches: no robots, lightbulbs, handshakes, puzzle pieces, or generic tech imagery
- Think about what makes THIS post different from others on similar topics

RENDERABILITY CONSTRAINTS — a downstream QA pass rejects any image that does not
plausibly match your description, so describe only what a single still frame can
actually show. Argument-shaped posts tempt you toward before/after comparisons;
those fail. Specifically:
- ONE subject. Never two people side by side representing two cases.
- No implied motion — nothing falling, rising, being lifted, propelled, or mid-transformation.
- No emotional state that depends on reading a face ("annoyed", "surprised", "waiting").
- No scale words a frame can't establish ("endless", "infinite", "stretching forever").
- No text, labels, numbers, charts, or writing anywhere in the scene.
- Prefer a single object, tool, or arrangement that carries the idea over a person doing something.
- Every noun you write must be visible in the frame. If it can only be inferred, cut it.
- ${SCENE_LEAVES_LOOK_TO_STYLE(style)}

Respond with ONLY the visual scene description, nothing else.`
        }
      ],
      max_tokens: CONCEPT_QA_MAX_TOKENS
    });

    const concept = response.choices?.[0]?.message?.content?.trim();
    if (concept && concept.length > 20) {
      return concept;
    }
    throw new Error('Response too short or empty');
  } catch (e) {
    console.log(`              ⚠️  Visual concept LLM failed (${e.message}), using keyword fallback`);
    return extractVisualConcept(title);
  }
}

// A QA rejection is usually a verdict on the concept, not the render. Ask for a
// replacement that is told exactly what failed, and forced to be simpler.
async function regenerateVisualConcept(title, category, rejectedConcept, reason) {
  try {
    const response = await openrouter.chat.completions.create({
      model: CONCEPT_QA_MODEL,
      usage: { include: true },
      messages: [{
        role: 'user',
        content: `An illustration concept was rejected by a vision QA judge. Write a replacement.

TITLE: ${title}
CATEGORY: ${category || 'general'}

REJECTED CONCEPT:
${rejectedConcept}

WHY THE RENDER FAILED TO MATCH IT:
${reason}

The rejected concept was too complex to draw. Your replacement must be simpler than it — not a rewording of the same scene.

HARD RULES:
- ONE subject only. If the rejected concept contained two people, two objects being compared, or a before/after, yours must contain exactly one thing.
- No implied motion, transformation, or action mid-flight.
- No emotional states, facial expressions, or postures that must be interpreted.
- No text, numbers, labels, charts, or writing.
- No superlatives or scale claims a single frame cannot show.
- Prefer one static object or arrangement over any person.
- Every noun must be literally visible. Cut anything inferred.
- ${SCENE_LEAVES_LOOK_TO_STYLE(getCategoryStyle(category))}

Two sentences maximum. Respond with ONLY the scene description.`
      }],
      max_tokens: CONCEPT_QA_MAX_TOKENS
    });
    const c = response.choices?.[0]?.message?.content?.trim();
    if (c && c.length > 20) return c;
    throw new Error('Response too short or empty');
  } catch (e) {
    console.log(`              ⚠️  Replacement concept failed (${e.message}), retrying the same concept`);
    return null;
  }
}

// The render prompt. The scene is the only subject. The post's title and
// summary are left out: an AI post's summary says "agent", and the renderer
// would draw one.
function createImagePrompt(category, visualConcept) {
  const style = getCategoryStyle(category);

  return `Create a sophisticated hand-drawn illustration for a professional blog header.

SCENE TO ILLUSTRATE (this is the whole subject):
${visualConcept}

Draw only what the scene names, plus the small background accents below. Add no figure, character, creature or object that the scene does not name.

HOUSE STYLE (sets the look only; it adds nothing to the scene):
Background: ${style.background}
Line Art Color: ${style.lineColor}
Drawing Style: ${style.style}
Background Accents (small and faint, behind the scene, never a subject of their own): ${style.accents}
Mood: ${style.personality}

CRITICAL STYLE REQUIREMENTS:
1. HAND-DRAWN ILLUSTRATION AESTHETIC - looks like skillful pen/pencil work, NOT photorealistic
2. LINE ART FOCUS - bold confident strokes, varying line weights, organic feeling
3. LIMITED COLOR PALETTE - background gradient + 2-3 accent colors maximum
4. NEGATIVE SPACE IS KEY - minimum 35% breathing room, composition not cluttered
5. SINGLE STRONG FOCAL POINT - the scene above, and nothing competing with it
6. SLIGHTLY WHIMSICAL - professional but with personality and charm
7. HORIZONTAL COMPOSITION - optimized for 16:9 landscape blog header format

WHAT TO INCLUDE:
- The scene above as the single central element
- Supporting linework that creates depth without clutter
- Subtle gradient background (not flat color)
- Organic imperfections that make it feel hand-crafted

WHAT TO ABSOLUTELY AVOID:
- NO text, letters, words, or typography of any kind
- NO realistic photographs or photographic elements
- NO faces with identifiable features (abstract figures OK)
- NO generic stock imagery the scene does not name (handshakes, laptops, lightbulbs)
- NO busy or cluttered compositions
- NO harsh digital gradients - keep it organic

OUTPUT SPECIFICATIONS:
- Dimensions: 1200x675 pixels (16:9 aspect ratio)
- Style: Editorial illustration suitable for professional tech/business blog
- Feel: Like something you'd see in a thoughtful independent publication

Create an illustration that makes someone want to click and read the article.`;
}

// Process and optimize image to WebP
async function optimizeImage(inputBuffer, outputPath) {
  try {
    const result = await sharp(inputBuffer)
      .resize(TARGET_WIDTH, TARGET_HEIGHT, {
        fit: 'cover',
        position: 'center'
      })
      .webp({
        quality: WEBP_QUALITY,
        effort: 6,
      })
      .toFile(outputPath);

    return result;
  } catch (e) {
    throw new Error(`Image optimization failed: ${e.message}`);
  }
}

// Pull the base64 image payload out of an OpenRouter chat response, wherever it hides
function extractImageBase64(message) {
  // OpenRouter format: images[].image_url.url
  if (message?.images && Array.isArray(message.images) && message.images.length > 0) {
    const imageData = message.images[0];
    if (imageData?.image_url?.url) return imageData.image_url.url.replace(/^data:image\/\w+;base64,/, '');
    if (typeof imageData === 'string') return imageData.replace(/^data:image\/\w+;base64,/, '');
    if (imageData?.url) return imageData.url.replace(/^data:image\/\w+;base64,/, '');
    if (imageData?.b64_json) return imageData.b64_json;
    throw new Error(`Unknown image format: ${JSON.stringify(imageData).substring(0, 100)}`);
  }
  // Content-array format (image_url parts or Gemini-style inline_data)
  if (message?.content && Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part.type === 'image_url' && part.image_url?.url) {
        return part.image_url.url.replace(/^data:image\/\w+;base64,/, '');
      }
      if (part.inline_data?.data) {
        return part.inline_data.data;
      }
    }
  }
  throw new Error(`No image found in response. Keys: ${Object.keys(message || {}).join(', ')}`);
}

// One render call. Throws on transport errors, empty responses, or missing image.
async function fetchImageBuffer(prompt) {
  // Without an aspect ratio the default renderer returns a 1024x1024 square,
  // and cropping it to 16:9 cut off the top and bottom of the scene. On
  // 2026-12-15, 3 of 4 square renders also had white bars down both sides; that
  // prompt also told the model to avoid white borders, which may have primed
  // them, and the line is gone. With the ratio set, 0 of the next 8 had any.
  // OpenRouter's chat API takes the ratio in image_config.
  const response = await openrouter.chat.completions.create({
    model: IMAGE_MODEL,
    modalities: ['text', 'image'],
    image_config: { aspect_ratio: '16:9' },
    messages: [{ role: 'user', content: prompt }],
    usage: { include: true }
  });
  const spent = ledger.add(IMAGE_MODEL, response.usage);
  console.log(`              💵 render $${spent.toFixed(4)} (${response.usage?.completion_tokens ?? '?'} out-tok, ${IMAGE_MODEL})`);

  const base64Data = extractImageBase64(response.choices?.[0]?.message);
  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length < 10 * 1024) {
    throw new Error(`Image payload suspiciously small (${buffer.length} bytes)`);
  }
  return buffer;
}

const MIN_OUTPUT_KB = 20;

// The vision judge gave no verdict. Not a rejection: rendering again cannot fix it.
class JudgeUnavailableError extends Error {}

// QA gate. Mechanical checks are free and run first; the vision judge only
// confirms what a script can't. A judge that gives no verdict throws, because an
// unchecked image that passes looks exactly like a checked one. The OpenAI client
// has already retried timeouts, rate limits and 5xx responses by then.
//
// A failure says whether the render or the scene was at fault. A mechanical
// failure is the render's: the same scene is drawn again rather than rewritten.
async function qaImage(imagePath, visualConcept, style) {
  const stat = fs.statSync(imagePath);
  if (stat.size < MIN_OUTPUT_KB * 1024) {
    return { pass: false, cause: 'render', reason: `output only ${Math.round(stat.size / 1024)}KB — likely blank or corrupt` };
  }
  const meta = await sharp(imagePath).metadata();
  if (meta.width !== TARGET_WIDTH || meta.height !== TARGET_HEIGHT) {
    return { pass: false, cause: 'render', reason: `dimensions ${meta.width}x${meta.height}, expected ${TARGET_WIDTH}x${TARGET_HEIGHT}` };
  }
  // The vision judge passed an image with a 31-pixel white strip along its
  // bottom edge on 2026-12-15, so blank edges are measured, not judged.
  const edges = await findBlankEdges(imagePath);
  if (edges.strips.length) {
    return { pass: false, cause: 'render', reason: `white strip at the edge of a dark image (${describeStrips(edges.strips)})` };
  }

  try {
    const b64 = fs.readFileSync(imagePath).toString('base64');
    const response = await openrouter.chat.completions.create({
      model: CONCEPT_QA_MODEL,
      usage: { include: true },
      max_tokens: CONCEPT_QA_MAX_TOKENS,
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: `data:image/webp;base64,${b64}` } },
          {
            type: 'text',
            text: `You are QA for blog header illustrations. The intended scene: "${visualConcept}".

The house style adds these on purpose. They are not part of the scene, and an image never fails for them:
- Background: ${style.background}
- Line colour: ${style.lineColor}
- Small background accents: ${style.accents}

Check the image against these rules:
1. No text, letters, words, or typography anywhere
2. Hand-drawn illustration style, not photorealistic
3. Not blank, garbled, or visually corrupted
4. Subject plausibly matches the intended scene
5. Nothing prominent that the scene does not name, apart from the house-style accents above (for example a robot, a person, a brain or a circuit board the scene never mentions)
6. One clear focal point, not cluttered

Respond with ONLY JSON: {"pass": true} or {"pass": false, "reason": "<which rule failed and why, briefly>"}`
          }
        ]
      }]
    });

    const text = response.choices?.[0]?.message?.content?.trim() || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('judge returned no JSON');
    const verdict = JSON.parse(jsonMatch[0]);
    if (typeof verdict.pass !== 'boolean') throw new Error('judge returned no pass/fail');
    return { pass: verdict.pass, cause: 'scene', reason: verdict.reason };
  } catch (e) {
    throw new JudgeUnavailableError(`Vision check unavailable (${e.message})`);
  }
}

const MAX_ATTEMPTS = 3;

// Generate → optimize → QA, retrying on transient API failures and QA rejections
async function generateImage({ prompt: promptIn, filename, concept: conceptIn, style, onConceptRejected = null, rebuildPrompt = null }) {
  let prompt = promptIn;
  let visualConcept = conceptIn;
  const outputPath = path.join(OUTPUT_DIR, `${filename}.webp`);
  // Rendered here and copied to OUTPUT_DIR only after QA passes, so a failed run
  // never leaves an unchecked image there or removes the one a post already has.
  const candidatePath = path.join(os.tmpdir(), `${filename}.unchecked.webp`);
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      if (attempt > 1) {
        const backoffMs = attempt * 4000;
        console.log(`              🔁 Attempt ${attempt}/${MAX_ATTEMPTS} (waiting ${backoffMs / 1000}s)...`);
        await new Promise(r => setTimeout(r, backoffMs));
      }

      const buffer = await fetchImageBuffer(prompt);
      const optimizeResult = await optimizeImage(buffer, candidatePath);

      const qa = await qaImage(candidatePath, visualConcept, style);
      if (!qa.pass) {
        lastError = new Error(`QA rejected: ${qa.reason}`);
        console.log(`              🚫 QA rejected (attempt ${attempt}): ${qa.reason}`);
        // A white strip or a corrupt file is the render's fault: draw the same
        // scene again. Telling the concept writer would rewrite a good scene.
        if (qa.cause === 'render') {
          if (attempt < MAX_ATTEMPTS) console.log(`              🎨 Render defect: drawing the same scene again`);
          continue;
        }
        // A judge rejection usually means the CONCEPT is unrenderable, not that
        // the render was unlucky — argument-shaped posts produce two-subject
        // before/after scenes that no single frame can satisfy. Re-rolling the
        // same concept just fails three times. Ask for a new one, told exactly
        // why the last attempt failed.
        if (attempt < MAX_ATTEMPTS && typeof onConceptRejected === 'function') {
          const next = await onConceptRejected(visualConcept, qa.reason);
          if (next) {
            visualConcept = next;
            prompt = rebuildPrompt(next);
            console.log(`              🧠 New concept: ${next.substring(0, 80)}...`);
          }
        }
        continue;
      }
      console.log(`              🔍 QA passed`);
      fs.copyFileSync(candidatePath, outputPath);
      fs.unlinkSync(candidatePath);

      return {
        path: `/images/generated/${filename}.webp`,
        fullPath: outputPath,
        size: Math.round(optimizeResult.size / 1024)
      };
    } catch (e) {
      if (e instanceof JudgeUnavailableError) {
        console.log(`              📁 Unchecked image kept at ${candidatePath}`);
        throw e;
      }
      lastError = e;
      console.log(`              ⚠️  Attempt ${attempt} failed: ${(e.message || String(e)).substring(0, 80)}`);
    }
  }

  if (fs.existsSync(candidatePath)) fs.unlinkSync(candidatePath);
  throw lastError || new Error('Image generation failed after retries');
}

// Update MDX file with new image
function updateMdxFile(filepath, newImagePath) {
  console.log(`              📝 Updating MDX file...`);
  console.log(`              📝 Filepath: ${filepath}`);
  console.log(`              📝 Image path: ${newImagePath}`);

  try {
    // Verify file exists
    if (!fs.existsSync(filepath)) {
      console.error(`              ❌ MDX file not found: ${filepath}`);
      return false;
    }

    let content = fs.readFileSync(filepath, 'utf-8');
    const originalContent = content;

    // Check if featureImage already exists - just update it
    if (content.match(/^featureImage:\s/m)) {
      console.log(`              📝 Updating existing featureImage`);
      content = content.replace(
        /^featureImage:\s*"[^"]*"/m,
        `featureImage: "${newImagePath}"`
      );
    } else {
      console.log(`              📝 Adding new featureImage field`);
      // Add featureImage on its own line after category line
      const lines = content.split('\n');
      let inserted = false;

      for (let i = 0; i < lines.length; i++) {
        if (lines[i].match(/^category:\s*["']/)) {
          console.log(`              📝 Found category at line ${i}: "${lines[i].substring(0, 40)}..."`);
          // Insert featureImage after this line
          lines.splice(i + 1, 0, `featureImage: "${newImagePath}"`);
          inserted = true;
          break;
        }
      }

      if (!inserted) {
        console.log(`              📝 Category not found, trying excerpt fallback`);
        // Fallback: insert after excerpt line
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].match(/^excerpt:\s*["']/)) {
            // Find the end of excerpt (might be multi-line)
            let j = i;
            while (j < lines.length && !lines[j].match(/"$/)) {
              j++;
            }
            lines.splice(j + 1, 0, `featureImage: "${newImagePath}"`);
            inserted = true;
            console.log(`              📝 Inserted after excerpt at line ${j}`);
            break;
          }
        }
      }

      if (!inserted) {
        console.error(`              ❌ Could not find category or excerpt to insert featureImage`);
        return false;
      }

      content = lines.join('\n');
    }

    // An unchanged file is success when it already names this exact image.
    // Regenerating over a correct featureImage is a no-op, not a failure —
    // reporting it as one marks a generated post as failed and tells the
    // operator to re-run work that already succeeded.
    if (content === originalContent) {
      if (originalContent.includes(`featureImage: "${newImagePath}"`)) {
        console.log(`              ✅ MDX already names this image — no change needed`);
        return true;
      }
      console.error(`              ❌ Content was not modified!`);
      return false;
    }

    // Write the file
    fs.writeFileSync(filepath, content);

    // Verify the write by reading back
    const verifyContent = fs.readFileSync(filepath, 'utf-8');
    if (verifyContent.includes(`featureImage: "${newImagePath}"`)) {
      console.log(`              ✅ MDX updated and verified`);
      return true;
    } else {
      console.error(`              ❌ Write verification failed - featureImage not found in file`);
      return false;
    }
  } catch (err) {
    console.error(`              ❌ Error updating MDX: ${err.message}`);
    return false;
  }
}

// Main function
async function main() {
  const args = process.argv.slice(2);
  const forceRegenerate = args.includes('--force');
  const specificFile = args.find(a => a.endsWith('.mdx'));

  // Create output directory
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  let files = fs.readdirSync(CONTENT_DIR).filter(f => f.endsWith('.mdx'));

  // If specific file requested
  if (specificFile) {
    files = files.filter(f => f === specificFile || f.includes(specificFile));
  }

  // State is the filesystem: a post is done when its generated webp exists.
  // Explicitly named files always regenerate; --force regenerates everything.
  const hasImage = (f) => fs.existsSync(path.join(OUTPUT_DIR, `${f.replace('.mdx', '')}.webp`));
  const remaining = files.filter(f => forceRegenerate || specificFile || !hasImage(f));

  console.log('');
  console.log('🎨 Signal Dispatch Illustration Generator v5.0');
  console.log('   OpenRouter + GPT-5 Image + QA gate');
  console.log('   Hand-drawn illustration style + Sharp WebP Optimization\n');
  console.log(`📂 Content type: ${CONTENT_TYPE}`);
  console.log(`📐 Output: ${TARGET_WIDTH}x${TARGET_HEIGHT} WebP @ quality ${WEBP_QUALITY}`);
  console.log(`📊 Status:`);
  console.log(`   Total ${CONTENT_TYPE}: ${files.length}`);
  console.log(`   Already have images: ${files.filter(hasImage).length}`);
  console.log(`   To generate: ${remaining.length}`);
  if (forceRegenerate) console.log('   ⚠️  Force regenerate mode - all images will be regenerated');
  console.log('');
  console.log('='.repeat(60) + '\n');

  const succeeded = [];
  const failed = [];
  const skipped = [];

  let count = 0;
  let totalSize = 0;
  let generatedCount = 0;

  for (const filename of remaining) {
    count++;
    const filepath = path.join(CONTENT_DIR, filename);
    const content = fs.readFileSync(filepath, 'utf-8');
    const frontmatter = extractFrontmatter(content);

    if (!frontmatter || !frontmatter.title) {
      console.log(`[${count}/${remaining.length}] ⚠️  Skipping: ${filename} (no frontmatter)`);
      skipped.push(filename);
      continue;
    }

    const shortTitle = frontmatter.title.length > 45
      ? frontmatter.title.substring(0, 42) + '...'
      : frontmatter.title;

    console.log(`[${count}/${remaining.length}] 🖼️  ${shortTitle}`);
    console.log(`              Category: ${frontmatter.category || 'default'}`);

    try {
      const postBody = extractPostBody(content);
      const visualConcept = await generateVisualConcept(
        frontmatter.title,
        frontmatter.excerpt || frontmatter.metaDescription || '',
        frontmatter.category,
        postBody
      );
      console.log(`              🧠 Visual concept: ${visualConcept.substring(0, 80)}...`);

      const rebuildPrompt = (concept) => createImagePrompt(frontmatter.category, concept);
      const onConceptRejected = (rejected, reason) => regenerateVisualConcept(
        frontmatter.title, frontmatter.category, rejected, reason
      );
      const result = await generateImage({
        prompt: rebuildPrompt(visualConcept),
        filename: filename.replace('.mdx', ''),
        concept: visualConcept,
        style: getCategoryStyle(frontmatter.category),
        onConceptRejected,
        rebuildPrompt
      });

      const mdxUpdated = updateMdxFile(filepath, result.path);
      totalSize += result.size;
      generatedCount++;
      if (mdxUpdated) {
        console.log(`              ✅ Generated: ${result.size}KB (image + MDX updated)`);
        succeeded.push(filename);
      } else {
        console.log(`              ⚠️  Generated: ${result.size}KB (image only - MDX update failed)`);
        failed.push(filename);
      }
    } catch (e) {
      const errorMsg = e.message || String(e);
      console.log(`              ❌ Error: ${errorMsg.substring(0, 160)}`);
      failed.push(filename);
      // Every later post would pay for a render that cannot be checked.
      if (e instanceof JudgeUnavailableError) {
        console.log(`\n🛑 Stopping: no vision check, so ${remaining.length - count} remaining post(s) were not attempted.`);
        break;
      }
    }

    // Rate limit - 2 seconds between requests (OpenRouter is more generous)
    await new Promise(r => setTimeout(r, 2000));
  }

  console.log('\n' + '='.repeat(60));
  console.log('📊 Run Summary:');
  console.log(`   ✅ Generated: ${succeeded.length}`);
  console.log(`   ❌ Failed: ${failed.length}`);
  console.log(`   ⏭️  Skipped: ${skipped.length}`);
  if (generatedCount > 0) {
    console.log(`   📦 Total size this run: ${Math.round(totalSize / 1024)}MB`);
    console.log(`   📏 Avg size per image: ${Math.round(totalSize / generatedCount)}KB`);
  }

  if (failed.length > 0) {
    console.log('\n❌ Failed this run (re-run by filename to retry):');
    failed.forEach(f => console.log(`   - ${f}`));
    process.exitCode = 1;
  }

  ledger.report();
  console.log('\n✨ Done!');
}

main().catch(console.error);
