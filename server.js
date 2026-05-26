require("dotenv").config();
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const PDFDocument = require("pdfkit");

const app = express();
const PORT = parseInt(process.env.PORT || "3000", 10) || 3000;

const COOKIE_NAME = "spa_sid";
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** @type {Map<string, { email: string, name: string, createdAt: number }>} */
const authSessions = new Map();

/** @type {Map<string, object>} sid -> skill profile */
const skillBySid = new Map();

/** legacy client sessionId -> profile (optional fallback) */
const skillSessions = new Map();

/** simple in-memory users map (not persisted, demo only) */
/** @type {Map<string, { email: string, name: string, passwordHash: string, createdAt: number }>} */
const users = new Map();

const jobsPath = path.join(__dirname, "data", "jobs.json");
const papersPath = path.join(__dirname, "data", "papers.json");
const paperContentsPath = path.join(__dirname, "data", "paper-contents.json");

let jobsCache = [];
let papersMeta = [];
let paperContents = {};

function loadJobs() {
  try {
    jobsCache = JSON.parse(fs.readFileSync(jobsPath, "utf8"));
  } catch (e) {
    console.error("Failed to load jobs:", e.message);
    jobsCache = [];
  }
}
function loadPapers() {
  try {
    papersMeta = JSON.parse(fs.readFileSync(papersPath, "utf8"));
    paperContents = JSON.parse(fs.readFileSync(paperContentsPath, "utf8"));
  } catch (e) {
    console.error("Failed to load papers:", e.message);
    papersMeta = [];
    paperContents = {};
  }
}
loadJobs();
loadPapers();

const SKILL_KEYS = ["analytical", "communication", "leadership", "technical", "strategic"];
const SKILL_LABELS = {
  analytical: "Analytical Aptitude",
  communication: "Executive Communication",
  leadership: "Leadership Presence",
  technical: "Technical Fluency",
  strategic: "Strategic Judgment",
};

function suggestExamsFromStudyHeuristic(studied) {
  const s = String(studied || "").toLowerCase();
  const out = [];
  const add = (x) => {
    if (x && !out.includes(x)) out.push(x);
  };
  if (/polity|constitution|governance|ethics/i.test(s)) add("UPSC CSE / State PSC (GS + Ethics focus)");
  if (/history|art\s*culture|heritage/i.test(s)) add("UPSC CSE / KPSC KAS (History & culture papers)");
  if (/geography|environment|climate/i.test(s)) add("UPSC CSE / KPSC KAS (Geography & environment)");
  if (/economy|budget|fiscal/i.test(s)) add("UPSC CSE / KPSC KAS (Economy & policy)");
  if (/current\s*affairs|editorial|news/i.test(s)) add("UPSC CSE / KPSC KAS (Current affairs integration)");
  if (/optional|sociology|public\s*admin|anthropology/i.test(s)) add("UPSC CSE (Optional paper track)");
  if (/kas|karnataka|kpsc/i.test(s)) add("KPSC KAS (Karnataka Administrative Services)");
  if (/group\s*b|psi|pdo|fda/i.test(s)) add("KPSC Group B / allied services (per notification)");
  if (/technical|gate|engineering|ae|je/i.test(s)) add("KPSC technical / AE-JE style exams (branch-specific)");
  if (/banking|ibps|rbi/i.test(s)) add("IBPS / RBI / other banking recruitment cycles");
  if (/ssc|chsl|cgl/i.test(s)) add("SSC CGL / CHSL (central government)");
  if (!out.length) add("KPSC KAS or UPSC CSE — map syllabus once you pick a primary track");
  return out.slice(0, 8);
}

function heuristicEligibility(ctx, skills) {
  const goalPath = (ctx && ctx.goalPath) === "job_roles" ? "job_roles" : "public_exam";
  const examFocus = (ctx && ctx.examFocus) || "KPSC KAS";
  const highest = (ctx && ctx.highestQualification) || "";
  const ugCourse = (ctx && ctx.ugCourse) || "";
  const pgCourse = (ctx && ctx.pgCourse) || "";
  const studied = (ctx && ctx.studiedSummary) || "";

  const examsFromStudy = suggestExamsFromStudyHeuristic(studied);
  const exams = [];
  if (/upsc/i.test(examFocus)) exams.push("UPSC CSE (Prelims + Mains)");
  if (/kas|kpsc/i.test(examFocus)) exams.push("KPSC KAS");
  if (/technical/i.test(examFocus)) exams.push("KPSC Technical Services (as per branch)");
  if (!exams.length) exams.push(examFocus);

  const mergedExams = Array.from(new Set([...examsFromStudy, ...exams])).slice(0, 10);

  const roles = [];
  const tech = skills && typeof skills.technical === "number" ? skills.technical : 60;
  if (/civil|ce|construction/i.test(ugCourse + " " + pgCourse)) roles.push("Assistant Engineer (Civil)");
  if (/computer|cs|it|software|data/i.test(ugCourse + " " + pgCourse)) roles.push("IT / Data analyst (government & PSU)");
  if (/mba|management/i.test(ugCourse + " " + pgCourse)) roles.push("Program / Operations roles (PSU / Govt missions)");
  if (/health|nhm|medical|nursing/i.test(String(ctx.careerInterests || "").toLowerCase() + studied)) roles.push("Health programme / NHM-style programme roles");
  if (/urban|planning|smart\s*city/i.test(String(ctx.careerInterests || "").toLowerCase())) roles.push("Urban planning / Smart City mission roles");
  if (tech >= 75) roles.push("Technical officer / specialist (subject to notification)");
  roles.push("Generalist administrative roles (subject to eligibility + notification)");

  if (goalPath === "public_exam") {
    return {
      goalPath,
      headline: "Public exam track: based on what you have studied so far, these exams are worth shortlisting (verify official notifications).",
      examsFromStudy: examsFromStudy.slice(0, 8),
      eligibleExams: mergedExams,
      eligibleJobRoles: [],
      jobRecommendations: [],
      notes: [
        highest ? `Qualification noted: ${highest}.` : "Qualification not provided.",
        "Final eligibility depends on age limits, category, degree specifics, and official notification criteria.",
      ],
    };
  }

  return {
    goalPath,
    headline: "Job track: roles that often align with your profile and interests (illustrative — verify each employer notification).",
    examsFromStudy: [],
    eligibleExams: [],
    eligibleJobRoles: Array.from(new Set(roles)).slice(0, 10),
    jobRecommendations: [],
    notes: [
      "Use Local Jobs to cross-check live openings; treat AI picks as a starting list.",
      "Tailor your CV to competencies shown in your skill radar after the assessment.",
    ],
  };
}

async function recommendExamPathWithLLM({ context, skills }) {
  const system = `You are an exam-prep counsellor for India (UPSC, KPSC, SSC, banking, technical services).
Return STRICT JSON with keys:
headline (string),
examsFromStudy (array 3-8 short strings; exams that fit what they already studied),
eligibleExams (array 4-10 short strings; broader shortlist aligned to goal),
eligibleJobRoles (always empty array []),
jobRecommendations (always empty array []),
notes (array 2-5 strings; must mention verifying official notification).`;

  const user = JSON.stringify({ context, skills });
  const raw = await openaiChat(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { json: true, temperature: 0.35, max_tokens: 800 }
  );
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed.headline !== "string") return null;
  return {
    goalPath: "public_exam",
    headline: parsed.headline.slice(0, 240),
    examsFromStudy: (Array.isArray(parsed.examsFromStudy) ? parsed.examsFromStudy : []).map((x) => String(x).slice(0, 120)).slice(0, 8),
    eligibleExams: (Array.isArray(parsed.eligibleExams) ? parsed.eligibleExams : []).map((x) => String(x).slice(0, 120)).slice(0, 12),
    eligibleJobRoles: [],
    jobRecommendations: [],
    notes: (Array.isArray(parsed.notes) ? parsed.notes : []).map((x) => String(x).slice(0, 220)).slice(0, 6),
  };
}

async function recommendJobPathWithLLM({ context, skills, jobsPreview }) {
  const system = `You are a career coach for public-sector and Bengaluru-region roles in India.
Return STRICT JSON with keys:
headline (string),
examsFromStudy (always []),
eligibleExams (always []),
eligibleJobRoles (array 6-12 short role titles as strings),
jobRecommendations (array of 3-6 objects). Each object MUST use this shape:
{"jobId": string (must match an id from provided catalog), "title": string, "organization": string, "fitSummary": string (1-2 sentences), "keySkills": string (comma-separated), "nextSteps": string (1 sentence)}.
Only use jobId values that exist in the catalog. If unsure, pick closest match.
notes (array 2-5 strings).`;

  const user = JSON.stringify({ context, skills, jobsCatalog: jobsPreview });
  const raw = await openaiChat(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { json: true, temperature: 0.35, max_tokens: 1200 }
  );
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed.headline !== "string") return null;
  const byId = new Map(jobsPreview.map((j) => [j.id, j]));
  const rawRecs = Array.isArray(parsed.jobRecommendations) ? parsed.jobRecommendations : [];
  const jobRecommendations = rawRecs
    .filter((r) => r && r.jobId && byId.has(String(r.jobId)))
    .map((r) => ({
      jobId: String(r.jobId),
      title: String(r.title || byId.get(String(r.jobId)).title).slice(0, 120),
      organization: String(r.organization || byId.get(String(r.jobId)).organization).slice(0, 120),
      fitSummary: String(r.fitSummary || "").slice(0, 320),
      keySkills: String(r.keySkills || "").slice(0, 200),
      nextSteps: String(r.nextSteps || "").slice(0, 220),
    }))
    .slice(0, 6);

  return {
    goalPath: "job_roles",
    headline: parsed.headline.slice(0, 240),
    examsFromStudy: [],
    eligibleExams: [],
    eligibleJobRoles: (Array.isArray(parsed.eligibleJobRoles) ? parsed.eligibleJobRoles : []).map((x) => String(x).slice(0, 120)).slice(0, 12),
    jobRecommendations,
    notes: (Array.isArray(parsed.notes) ? parsed.notes : []).map((x) => String(x).slice(0, 220)).slice(0, 6),
  };
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

/** 10 answers (0–3): pairs map to each skill */
function computeProfileFrom10(answers) {
  const skills = {};
  for (let s = 0; s < 5; s++) {
    const key = SKILL_KEYS[s];
    const a = Number(answers[s * 2]) || 0;
    const b = Number(answers[s * 2 + 1]) || 0;
    const avg = (clamp(a, 0, 3) + clamp(b, 0, 3)) / 2;
    let score = Math.round(48 + avg * 16 + (s % 2 === 0 ? 3 : -2));
    score = clamp(score, 40, 98);
    skills[key] = score;
  }
  const gaps = [];
  SKILL_KEYS.forEach((key) => {
    const sc = skills[key];
    if (sc < 75) {
      gaps.push({
        key,
        label: SKILL_LABELS[key],
        score: sc,
        gapLevel: sc < 60 ? "High" : sc < 68 ? "Medium" : "Low",
      });
    }
  });
  gaps.sort((a, b) => a.score - b.score);
  return { skills, gaps };
}

function pruneAuthSessions() {
  const now = Date.now();
  for (const [id, s] of authSessions) {
    if (now - s.createdAt > SESSION_MAX_AGE_MS) authSessions.delete(id);
  }
}

function createAuthSession(user) {
  pruneAuthSessions();
  const id = crypto.randomBytes(32).toString("hex");
  authSessions.set(id, { email: user.email, name: user.name, createdAt: Date.now() });
  return id;
}

function getDemoCreds() {
  return {
    email: process.env.DEMO_EMAIL || "demo@smartpath.ai",
    password: process.env.DEMO_PASSWORD || "demo123",
  };
}

function requireAuth(req, res, next) {
  const sid = req.cookies && req.cookies[COOKIE_NAME];
  if (!sid || !authSessions.has(sid)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  req.authSid = sid;
  req.user = authSessions.get(sid);
  next();
}

function getOpenAIKey() {
  return process.env.OPENAI_API_KEY || "";
}

function getGroqKey() {
  return process.env.GROQ_API_KEY || "";
}

function getAiProvider() {
  // Prefer explicit provider; otherwise auto-pick based on configured keys
  const p = (process.env.AI_PROVIDER || "").toLowerCase().trim();
  if (p === "groq" || p === "openai") return p;
  if (getGroqKey()) return "groq";
  return "openai";
}

function getAiBaseUrl() {
  return getAiProvider() === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1";
}

function getAiKey() {
  return getAiProvider() === "groq" ? getGroqKey() : getOpenAIKey();
}

const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

function getAiModel() {
  return getAiProvider() === "groq" ? GROQ_MODEL : OPENAI_MODEL;
}

async function openaiChat(messages, { json = false, temperature = 0.35, max_tokens = 1200 } = {}) {
  const key = getAiKey();
  if (!key) throw new Error(getAiProvider() === "groq" ? "GROQ_API_KEY is not set" : "OPENAI_API_KEY is not set");
  const body = {
    model: getAiModel(),
    messages,
    temperature,
    max_tokens,
  };
  if (json) body.response_format = { type: "json_object" };
  const res = await fetch(`${getAiBaseUrl()}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || res.statusText || "OpenAI error";
    throw new Error(msg);
  }
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error("Empty model response");
  return text;
}

async function openaiChatStream(messages, { temperature = 0.5, max_tokens = 900 } = {}) {
  const key = getAiKey();
  if (!key) throw new Error(getAiProvider() === "groq" ? "GROQ_API_KEY is not set" : "OPENAI_API_KEY is not set");
  const res = await fetch(`${getAiBaseUrl()}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: getAiModel(),
      messages,
      temperature,
      max_tokens,
      stream: true,
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText.slice(0, 200) || res.statusText);
  }
  return res.body;
}

async function enrichAssessmentWithLLM({ skills, gaps, context }) {
  const system = `You are an executive coach and psychometric interpreter. Output strictly JSON with keys:
narrative (string, 2-4 sentences, second person),
coachingPriorities (array of 3 short strings),
gaps (array of objects: key one of analytical|communication|leadership|technical|strategic, label string, score integer 40-98, gapLevel High|Medium|Low, insight string one sentence).
Base scores on the provided numeric skills but you may adjust each score by at most ±6 to reflect the user's written context. Sort gaps by ascending score.`;

  const user = JSON.stringify({
    skills,
    heuristicGaps: gaps,
    context,
  });

  const raw = await openaiChat(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { json: true, temperature: 0.35, max_tokens: 900 }
  );

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.narrative !== "string") return null;

  const outGaps = Array.isArray(parsed.gaps) ? parsed.gaps : [];
  const cleanedGaps = outGaps
    .filter((g) => g && SKILL_KEYS.includes(g.key))
    .map((g) => ({
      key: g.key,
      label: String(g.label || SKILL_LABELS[g.key] || g.key),
      score: clamp(parseInt(g.score, 10) || skills[g.key] || 60, 40, 98),
      gapLevel: ["High", "Medium", "Low"].includes(g.gapLevel) ? g.gapLevel : "Medium",
      insight: String(g.insight || "").slice(0, 280),
    }));

  const mergedSkills = { ...skills };
  cleanedGaps.forEach((g) => {
    mergedSkills[g.key] = g.score;
  });

  return {
    narrative: parsed.narrative.slice(0, 1200),
    coachingPriorities: (parsed.coachingPriorities || []).slice(0, 5).map((x) => String(x).slice(0, 200)),
    gaps: cleanedGaps.length ? cleanedGaps : gaps,
    skills: mergedSkills,
  };
}

function heuristicNarrative(skills, context) {
  const ranked = SKILL_KEYS.map((k) => ({ k, s: skills[k] })).sort((a, b) => a.s - b.s);
  const weakest = ranked[0];
  const strongest = ranked[ranked.length - 1];
  const exam = context.examFocus || "your target examination";
  if (weakest.s >= 80) {
    return `For ${exam}, your self-ratings sit in a tight band (${weakest.s}–${strongest.s}/100) across analytical, communication, leadership, technical, and strategic dimensions—suggesting a balanced baseline. Keep pressure-testing with mocks, essays, and peer review so strengths stay exam-relevant as the syllabus evolves.`;
  }
  return `Based on your responses and focus on ${exam}, your profile shows mixed depth: ${SKILL_LABELS[weakest.k]} is a relative development edge (${weakest.s}/100) compared with ${SKILL_LABELS[strongest.k]} (${strongest.s}/100). Prioritise deliberate practice on that edge through structured writing, data drills, and stakeholder simulations.`;
}

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: "256kb" }));

/** New stack: Vite build in frontend/dist + FastAPI on port 8000 (see npm run stack) */
const spaDistPath = path.join(__dirname, "frontend", "dist");
const spaIndexPath = path.join(spaDistPath, "index.html");
const spaBuilt = fs.existsSync(spaIndexPath);
let apiProxiedToFastAPI = false;
if (spaBuilt && process.env.DISABLE_SPA_STACK !== "1") {
  try {
    const { createProxyMiddleware } = require("http-proxy-middleware");
    const target = process.env.FASTAPI_URL || "http://127.0.0.1:8000";
    app.use(
      "/api",
      createProxyMiddleware({
        target,
        changeOrigin: true,
        timeout: 60_000,
        proxyTimeout: 60_000,
        logLevel: "warn",
        on: {
          error(_err, _req, res) {
            try {
              if (!res.headersSent && typeof res.status === "function") {
                res.status(503).json({
                  ok: false,
                  error: "Backend_unreachable",
                  hint: `Start FastAPI on port 8000 (npm run api from repo root). Proxy target was ${target}.`,
                });
              }
            } catch (_) {}
          },
        },
      })
    );
    apiProxiedToFastAPI = true;
    console.log(`[SmartPath] New UI enabled: static ${spaDistPath}, /api -> ${target}`);
  } catch (_e) {
    console.warn("[SmartPath] Run: npm install http-proxy-middleware");
  }
}

if (!apiProxiedToFastAPI) {
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    jobsLoaded: jobsCache.length,
    ai: Boolean(getAiKey()),
    provider: getAiProvider(),
    model: getAiModel(),
  });
});

app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }

  const normEmail = String(email).toLowerCase();
  const hash = crypto.createHash("sha256").update(String(password)).digest("hex");

  // If user exists, validate password
  if (users.has(normEmail)) {
    const u = users.get(normEmail);
    if (u.passwordHash !== hash) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    const sid = createAuthSession({ email: u.email, name: u.name });
    res.cookie(COOKIE_NAME, sid, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_MAX_AGE_MS,
    });
    return res.json({ user: { email: u.email, name: u.name } });
  }

  // If not registered yet, automatically create a demo user for any credentials.
  const cleanName = (req.body.name && String(req.body.name).slice(0, 80)) || normEmail.split("@")[0];
  users.set(normEmail, {
    email: normEmail,
    name: cleanName,
    passwordHash: hash,
    createdAt: Date.now(),
  });

  const sid = createAuthSession({ email: normEmail, name: cleanName });
  res.cookie(COOKIE_NAME, sid, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_MS,
  });
  res.json({ user: { email: normEmail, name: cleanName } });
});

app.post("/api/auth/register", (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: "Name, email, and password are required" });
  }
  const normEmail = String(email).toLowerCase();
  if (!normEmail.includes("@") || normEmail.length > 160) {
    return res.status(400).json({ error: "Enter a valid email address" });
  }
  // If they re-register, just overwrite in-memory user for convenience
  const cleanName = String(name).trim().slice(0, 80) || normEmail.split("@")[0];
  const hash = crypto.createHash("sha256").update(String(password)).digest("hex");
  users.set(normEmail, {
    email: normEmail,
    name: cleanName,
    passwordHash: hash,
    createdAt: Date.now(),
  });

  const sid = createAuthSession({ email: normEmail, name: cleanName });
  res.cookie(COOKIE_NAME, sid, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_MS,
  });
  res.json({ user: { email: normEmail, name: cleanName } });
});

app.post("/api/auth/logout", (req, res) => {
  const sid = req.cookies && req.cookies[COOKIE_NAME];
  if (sid) authSessions.delete(sid);
  res.clearCookie(COOKIE_NAME, { path: "/" });
  res.json({ ok: true });
});

app.get("/api/auth/me", (req, res) => {
  const sid = req.cookies && req.cookies[COOKIE_NAME];
  if (!sid || !authSessions.has(sid)) {
    return res.status(401).json({ error: "Not signed in" });
  }
  const u = authSessions.get(sid);
  res.json({ user: { email: u.email, name: u.name } });
});

app.get("/api/jobs", (req, res) => {
  const q = (req.query.q || "").toString().trim().toLowerCase();
  if (!q) return res.json({ jobs: jobsCache });
  const jobs = jobsCache.filter((j) => {
    const hay = `${j.title} ${j.organization} ${j.location} ${j.category} ${(j.tags || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });
  res.json({ jobs });
});

app.post("/api/assessment", requireAuth, async (req, res) => {
  const { answers, likert, context, sessionId } = req.body || {};
  const goalPathRaw = String((context && context.goalPath) || "public_exam").toLowerCase();
  const goalPath = goalPathRaw === "job_roles" ? "job_roles" : "public_exam";

  const ctx = {
    goalPath,
    targetRole: String((context && context.targetRole) || "").slice(0, 200),
    yearsExperience: clamp(parseInt((context && context.yearsExperience) || "0", 10) || 0, 0, 45),
    responsibilities: String((context && context.responsibilities) || "").slice(0, 900),
    examFocus: String((context && context.examFocus) || "").slice(0, 120),
    highestQualification: String((context && context.highestQualification) || "").slice(0, 40),
    ugCourse: String((context && context.ugCourse) || "").slice(0, 80),
    pgCourse: String((context && context.pgCourse) || "").slice(0, 80),
    studiedSummary: String((context && context.studiedSummary) || "").slice(0, 800),
    careerInterests: String((context && context.careerInterests) || "").slice(0, 600),
    preferredSector: String((context && context.preferredSector) || "").slice(0, 80),
    workPreference: String((context && context.workPreference) || "").slice(0, 120),
    timelineMonths: clamp(parseInt((context && context.timelineMonths) || "0", 10) || 0, 0, 60),
  };

  let arr = likert || answers;
  if (!Array.isArray(arr) && answers && typeof answers === "object") {
    arr = Array.from({ length: 10 }, (_, i) => answers[`q${i}`] ?? answers[i]);
  }
  if (!Array.isArray(arr) || arr.length !== 10) {
    return res.status(400).json({ error: "likert must be an array of 10 numbers (0–3)" });
  }

  const base = computeProfileFrom10(arr.map((x) => Number(x)));
  let narrative = heuristicNarrative(base.skills, ctx);
  let coachingPriorities = [
    "Weekly retrospective: 3 decisions you would re-run with better data.",
    "One timed written brief (500 words) on a current policy trade-off.",
    "Peer feedback loop: ask two colleagues for one blind spot each.",
  ];
  let gaps = base.gaps;
  let skills = base.skills;
  let recommendations = heuristicEligibility(ctx, base.skills);

  if (getAiKey()) {
    try {
      const enriched = await enrichAssessmentWithLLM({ skills: base.skills, gaps: base.gaps, context: ctx });
      if (enriched) {
        narrative = enriched.narrative;
        coachingPriorities = enriched.coachingPriorities.length ? enriched.coachingPriorities : coachingPriorities;
        gaps = enriched.gaps;
        skills = enriched.skills;
      }
    } catch (e) {
      console.warn("LLM enrichment failed:", e.message);
    }
    try {
      if (goalPath === "public_exam") {
        const rec = await recommendExamPathWithLLM({ context: ctx, skills });
        if (rec) {
          recommendations = {
            ...recommendations,
            ...rec,
            examsFromStudy: rec.examsFromStudy.length ? rec.examsFromStudy : recommendations.examsFromStudy,
            eligibleExams: rec.eligibleExams.length ? rec.eligibleExams : recommendations.eligibleExams,
          };
        }
      } else {
        const jobsPreview = jobsCache.slice(0, 24).map((j) => ({
          id: j.id,
          title: j.title,
          organization: j.organization,
          category: j.category,
          tags: j.tags || [],
        }));
        const rec = await recommendJobPathWithLLM({ context: ctx, skills, jobsPreview });
        if (rec) {
          recommendations = {
            ...recommendations,
            ...rec,
            eligibleJobRoles: rec.eligibleJobRoles.length ? rec.eligibleJobRoles : recommendations.eligibleJobRoles,
            jobRecommendations: rec.jobRecommendations.length ? rec.jobRecommendations : recommendations.jobRecommendations,
          };
        }
      }
    } catch (e) {
      console.warn("Eligibility recommendation failed:", e.message);
    }
  }

  const profile = {
    skills,
    gaps,
    narrative,
    coachingPriorities,
    recommendations,
    context: ctx,
    updatedAt: Date.now(),
  };

  skillBySid.set(req.authSid, profile);
  if (sessionId && typeof sessionId === "string") {
    skillSessions.set(sessionId, profile);
  }

  res.json({
    skills,
    gaps,
    narrative,
    coachingPriorities,
    recommendations,
    usedLlm: Boolean(getAiKey()),
  });
});

app.get("/api/skill-gap", requireAuth, (req, res) => {
  const data = skillBySid.get(req.authSid);
  if (!data) {
    return res.json({
      skills: null,
      gaps: [],
      narrative: null,
      coachingPriorities: [],
      message: "No assessment for this account yet.",
    });
  }
  res.json({
    skills: data.skills,
    gaps: data.gaps,
    narrative: data.narrative,
    coachingPriorities: data.coachingPriorities || [],
    recommendations: data.recommendations || null,
  });
});

app.get("/api/papers", requireAuth, (_req, res) => {
  res.json({ papers: papersMeta });
});

app.get("/api/papers/:id/download", requireAuth, (req, res) => {
  const id = req.params.id;
  const meta = papersMeta.find((p) => p.id === id);
  if (meta && meta.type === "official_link" && meta.url) {
    return res.json({ type: "official_link", url: meta.url });
  }
  const pack = paperContents[id];
  if (!meta || !pack || !Array.isArray(pack.lines)) {
    return res.status(404).json({ error: "Paper not found" });
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${meta.id}-smartpath-sample.pdf"`);

  const doc = new PDFDocument({ margin: 50, size: "A4" });
  doc.pipe(res);
  doc.fontSize(11).fillColor("#222222");
  doc.text(meta.title, { underline: true });
  doc.moveDown();
  pack.lines.forEach((line) => {
    doc.fontSize(line.length < 2 ? 10 : 10).text(line || " ", { paragraphGap: 4 });
  });
  doc.end();
});

app.post("/api/quiz/generate", requireAuth, async (req, res) => {
  const exam = String((req.body && req.body.exam) || "KAS").slice(0, 80);
  const count = clamp(parseInt((req.body && req.body.count) || "5", 10) || 5, 3, 25);
  if (!getAiKey()) {
    return res.status(503).json({ error: "Quiz generation requires an AI key on the server (GROQ_API_KEY or OPENAI_API_KEY)." });
  }
  const maxTokens = clamp(900 + count * 180, 1200, 8000);
  const sys = `You write fair multiple-choice practice questions for Indian competitive exams. Return JSON object with key "questions" array of length ${count}. Each item: {"question": string, "options": [4 strings], "correctIndex": 0-3, "explanation": string}. Tailor to exam: ${exam}. No markdown.`;
  try {
    const raw = await openaiChat(
      [
        { role: "system", content: sys },
        { role: "user", content: `Generate ${count} questions for ${exam} preparation.` },
      ],
      { json: true, temperature: 0.55, max_tokens: maxTokens }
    );
    const parsed = JSON.parse(raw);
    const questions = Array.isArray(parsed.questions) ? parsed.questions : [];
    const cleaned = questions
      .filter((q) => q && q.question && Array.isArray(q.options) && q.options.length === 4)
      .map((q) => ({
        question: String(q.question).slice(0, 500),
        options: q.options.map((o) => String(o).slice(0, 220)),
        correctIndex: clamp(parseInt(q.correctIndex, 10) || 0, 0, 3),
        explanation: String(q.explanation || "").slice(0, 400),
      }))
      .slice(0, count);
    if (!cleaned.length) return res.status(500).json({ error: "Model returned no usable questions" });
    res.json({ exam, questions: cleaned });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || "Quiz generation failed" });
  }
});

app.post("/api/chat", requireAuth, async (req, res) => {
  const messages = (req.body && req.body.messages) || [];
  const stream = Boolean(req.body && req.body.stream);
  if (!Array.isArray(messages) || !messages.length) {
    return res.status(400).json({ error: "messages array required" });
  }
  const trimmed = messages
    .filter((m) => m && (m.role === "user" || m.role === "assistant" || m.role === "system"))
    .slice(-20)
    .map((m) => ({ role: m.role, content: String(m.content || "").slice(0, 8000) }));

  if (!getAiKey()) {
    return res.status(503).json({
      error: "Chat requires an AI key on the server (GROQ_API_KEY or OPENAI_API_KEY). Add it to your environment and restart the server.",
    });
  }

  const sys = {
    role: "system",
    content:
      "You are Smart Path AI, a concise career and exam-prep coach for Karnataka public sector and executive roles. Prefer bullet points when listing steps. If unsure about official rules, say policies can change and suggest verifying on the official portal.",
  };

  if (!stream) {
    try {
      const text = await openaiChat([sys, ...trimmed], { temperature: 0.45, max_tokens: 900 });
      return res.json({ reply: text });
    } catch (e) {
      return res.status(500).json({ error: e.message || "Chat failed" });
    }
  }

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Accel-Buffering", "no");

  try {
    const body = await openaiChatStream([sys, ...trimmed], { temperature: 0.45, max_tokens: 900 });
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split("\n");
      sseBuffer = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const payload = line.slice(6).trim();
          if (payload === "[DONE]") continue;
          try {
            const j = JSON.parse(payload);
            const piece = j.choices?.[0]?.delta?.content;
            if (piece) res.write(piece);
          } catch (_) {}
        }
      }
    }
    if (sseBuffer.startsWith("data: ")) {
      const payload = sseBuffer.slice(6).trim();
      if (payload && payload !== "[DONE]") {
        try {
          const j = JSON.parse(payload);
          const piece = j.choices?.[0]?.delta?.content;
          if (piece) res.write(piece);
        } catch (_) {}
      }
    }
    res.end();
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: e.message });
    else res.end();
  }
});

} // end if (!apiProxiedToFastAPI) — legacy Express /api routes

if (spaBuilt) {
  app.use(express.static(spaDistPath));
}
app.use(express.static(path.join(__dirname, "public")));

if (spaBuilt) {
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) return next();
    if (req.method !== "GET") return next();
    if (path.extname(req.path)) return next();
    res.sendFile(spaIndexPath, (err) => {
      if (err) next();
    });
  });
}

function startServer(preferredPort, maxTries = 10) {
  let tries = 0;
  const attempt = (port) => {
    const server = app.listen(port, () => {
      console.log(`Smart Path AI server http://localhost:${port}`);
      console.log(`Demo login: ${getDemoCreds().email} / ${getDemoCreds().password}`);
      if (!getAiKey()) console.warn("AI key not set — chat and quiz generation disabled until configured.");
    });
    server.on("error", (err) => {
      if (err && err.code === "EADDRINUSE" && tries < maxTries) {
        tries += 1;
        const nextPort = port + 1;
        console.warn(`Port ${port} in use. Trying ${nextPort}...`);
        attempt(nextPort);
        return;
      }
      console.error("Failed to start server:", err && err.message ? err.message : err);
      process.exit(1);
    });
  };
  attempt(preferredPort);
}

startServer(PORT);
