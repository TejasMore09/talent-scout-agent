/**
 * Realistic, deterministic fixture data for mock mode.
 *
 * Postings, and the batch analysis's reading of each one, are generated from a seed (the
 * run id). Stats, evidence, skills, seniority, the recommendation and the brief are then
 * computed from them with the same rules as the backend (src/scout/analysis.py and
 * nodes/brief.py), so every number in a mock brief matches its evidence. Mock-only: the
 * real numbers come from the Python backend.
 */
import { formatMoney, formatPercent, plural } from "@/lib/format";
import type {
  BatchResult,
  BriefRunNotes,
  EmployerConcentration,
  Confidence,
  ConfidenceKind,
  FxConversion,
  Insight,
  MarketBrief,
  OutlookAssessment,
  OutlookRating,
  OutlookSignal,
  PayPeriod,
  PayStats,
  Posting,
  PostingAnalysis,
  PostingPay,
  RecommendationStats,
  SalaryBucket,
  SeniorityLevel,
  SeniorityStats,
  SkillCount,
  Stats,
} from "@/lib/api/types";

// ---------- Seeded randomness ----------

type Random = () => number;

/** FNV-1a hash: turns a string seed into a 32-bit number. */
function hashString(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Mulberry32: a tiny seeded PRNG, so the same run id always yields the same postings. */
function createRandom(seed: string): Random {
  let state = hashString(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function between(random: Random, min: number, max: number): number {
  return min + random() * (max - min);
}

// ---------- Market profiles ----------

interface CountryProfile {
  currency: string;
  companies: readonly string[];
  /** Other cities, used when the search falls back to country-wide postings. */
  cities: readonly string[];
  /** Places abroad that local job boards advertise for: those postings are excluded as overseas. */
  overseas: readonly string[];
  /** Typical annual pay range (local currency) for a mid-level professional role. */
  salary: { min: number; max: number };
  /** Rounding unit for generated annual salaries. */
  salaryStep: number;
  /** How disclosed salaries are usually quoted in this market. */
  periodMix: readonly (readonly [period: PayPeriod, share: number])[];
}

const COUNTRY_PROFILES: Record<string, CountryProfile> = {
  in: {
    currency: "INR",
    companies: [
      "Flipkart", "Swiggy", "Razorpay", "PhonePe", "Infosys", "Accenture", "Deloitte",
      "Myntra", "Fractal Analytics", "Mu Sigma", "Walmart Global Tech", "Tata Consultancy Services",
      "Target India", "Meesho", "Zeta",
    ],
    cities: ["Mumbai", "Chennai", "Visakhapatnam", "Kandla, Gujarat", "Pune"],
    overseas: ["Dubai, UAE", "Doha, Qatar", "Muscat, Oman"],
    salary: { min: 600_000, max: 2_600_000 },
    salaryStep: 10_000,
    periodMix: [["monthly", 0.3], ["annual", 0.7]],
  },
  us: {
    currency: "USD",
    companies: [
      "Dell Technologies", "Oracle", "Indeed", "Charles Schwab", "Visa", "H-E-B", "Q2",
      "Expedia Group", "Bumble", "Atlassian", "IBM", "Tesla", "Whole Foods Market", "Workrise",
    ],
    cities: ["Houston, TX", "New Orleans, LA", "Seattle, WA", "Norfolk, VA"],
    overseas: ["Toronto, Canada", "Mexico City, Mexico"],
    salary: { min: 85_000, max: 175_000 },
    salaryStep: 1_000,
    periodMix: [["hourly", 0.15], ["annual", 0.85]],
  },
  gb: {
    currency: "GBP",
    companies: [
      "Monzo", "Deliveroo", "HSBC", "Barclays", "Ocado Technology", "BBC", "Revolut", "Sky",
      "Wise", "Lloyds Banking Group", "Sainsbury's", "Arcadis",
    ],
    cities: ["Aberdeen", "Liverpool", "Southampton", "Glasgow"],
    overseas: ["Dublin, Ireland", "Amsterdam, Netherlands"],
    salary: { min: 38_000, max: 92_000 },
    salaryStep: 500,
    periodMix: [["daily", 0.1], ["hourly", 0.05], ["annual", 0.85]],
  },
};

const PERIOD_MULTIPLIER: Record<PayPeriod, number> = { hourly: 2080, daily: 260, monthly: 12, annual: 1 };
const PERIOD_TEXT: Record<PayPeriod, string> = {
  hourly: "per hour",
  daily: "per day",
  monthly: "per month",
  annual: "per annum",
};

/** Lower-case place names used to guess the country when the user didn't pick one. */
const PLACE_TO_COUNTRY: Record<string, string> = {
  bangalore: "in", bengaluru: "in", mumbai: "in", pune: "in", hyderabad: "in", delhi: "in",
  chennai: "in", india: "in", gurgaon: "in", noida: "in", kochi: "in", kerala: "in",
  texas: "us", austin: "us", dallas: "us", houston: "us", "new york": "us", seattle: "us",
  "san francisco": "us", california: "us", chicago: "us", boston: "us",
  london: "gb", manchester: "gb", edinburgh: "gb", bristol: "gb", leeds: "gb", aberdeen: "gb",
};

/** Region used in "No postings in <city> or <region>" when the search widens. */
const PLACE_TO_REGION: Record<string, string> = {
  kochi: "Kerala", bangalore: "Karnataka", bengaluru: "Karnataka", mumbai: "Maharashtra",
  austin: "Texas", dallas: "Texas", houston: "Texas", london: "Greater London", aberdeen: "Scotland",
};

export function inferCountry(location: string | null): string {
  const text = (location ?? "").toLowerCase();
  const match = Object.entries(PLACE_TO_COUNTRY).find(([place]) => text.includes(place));
  return match ? match[1] : "us";
}

export function regionFor(location: string): string {
  const text = location.toLowerCase();
  const match = Object.entries(PLACE_TO_REGION).find(([place]) => text.includes(place));
  return match ? match[1] : "the surrounding region";
}

export function currencyForCountry(country: string): string {
  return (COUNTRY_PROFILES[country] ?? COUNTRY_PROFILES.us).currency;
}

/** Mock ECB reference rates (units per EUR), as the backend's FX_PER_EUR. */
const FX_PER_EUR: Record<string, number> = {
  EUR: 1, USD: 1.08, GBP: 0.84, INR: 90.5, AUD: 1.64, CAD: 1.49, SGD: 1.45, CHF: 0.95,
};
const FX_RATES_DATE = "2026-12-11";

/** A dated conversion if the user asked for another currency we have a rate for. */
export function fxConversion(local: string, requested: string | null): FxConversion | null {
  if (!requested || requested === local || !(local in FX_PER_EUR) || !(requested in FX_PER_EUR)) return null;
  return {
    from_currency: local,
    to_currency: requested,
    rate: FX_PER_EUR[requested] / FX_PER_EUR[local],
    rate_date: FX_RATES_DATE,
    source: "ECB",
  };
}

/** A skill and the share of postings that typically mention it. */
type SkillWeight = readonly [skill: string, share: number];

const DATA_SKILLS: readonly SkillWeight[] = [
  ["SQL", 0.78], ["Python", 0.56], ["Excel", 0.5], ["Power BI", 0.42], ["Tableau", 0.32],
  ["Google Analytics", 0.3], ["Statistics", 0.26], ["A/B testing", 0.15],
  ["Snowflake", 0.12], ["Looker", 0.11], ["dbt", 0.09],
];
const ENGINEERING_SKILLS: readonly SkillWeight[] = [
  ["TypeScript", 0.52], ["AWS", 0.46], ["React", 0.44], ["Python", 0.4], ["SQL", 0.34],
  ["Docker", 0.31], ["CI/CD", 0.3], ["Kubernetes", 0.25], ["Java", 0.22],
];
const TRADES_SKILLS: readonly SkillWeight[] = [
  ["Commercial diving certificate", 0.72], ["MIG welding", 0.66], ["TIG welding", 0.5], ["Offshore safety (BOSIET)", 0.48],
  ["NDT inspection", 0.4], ["Rigging", 0.3], ["Hydraulic tools", 0.26], ["Arc welding", 0.2],
];
const GENERAL_SKILLS: readonly SkillWeight[] = [
  ["Jira", 0.56], ["Confluence", 0.48], ["SQL", 0.41], ["Excel", 0.4], ["Figma", 0.35],
  ["Amplitude", 0.3], ["Miro", 0.24], ["Productboard", 0.2], ["Mixpanel", 0.18],
];

/** Vague names the batch analysis sometimes reads; the skill filter drops them (as the backend does). */
const VAGUE_EXTRAS: readonly string[] = ["Communication skills", "Problem solving", "Teamwork"];

/** A skill name that only restates the role ("Data analysis" for a Data Analyst): also dropped. */
function restatingSkillFor(role: string): string {
  const text = role.toLowerCase();
  if (/weld/.test(text)) return "Welding";
  if (/analyst/.test(text)) return "Data analysis";
  if (/engineer|developer/.test(text)) return "Software development";
  if (/manager/.test(text)) return "Product management";
  return `${role} experience`;
}

/** Houston (the clarified "Engineer, Texas" run): one employer posts many ads for the same skill. */
const CONCENTRATED_EMPLOYER = { place: /houston/i, name: "Elastic", skill: "Elasticsearch", share: 0.32 };

function skillPoolFor(role: string): readonly SkillWeight[] {
  const text = role.toLowerCase();
  if (/weld|diver|technician|mechanic|electrician/.test(text)) return TRADES_SKILLS;
  if (/data|analyst|analytics|bi\b/.test(text)) return DATA_SKILLS;
  if (/engineer|developer|software|devops|programmer/.test(text)) return ENGINEERING_SKILLS;
  return GENERAL_SKILLS;
}

/** Title variants and how senior each one pays relative to the base range. */
function titleVariantsFor(role: string, juniorAsked: boolean): readonly (readonly [title: string, payFactor: number])[] {
  const variants: (readonly [string, number])[] = [
    [role, 1], [role, 1], [`Senior ${role}`, 1.3], [`Senior ${role}`, 1.3],
    [`${role} II`, 1.12], [`Lead ${role}`, 1.5], [`Junior ${role}`, 0.72], [`Associate ${role}`, 0.8],
  ];
  // Entry-level ads exist, but are a minority: the seniority insight shows how few.
  if (juniorAsked) variants.push([`Graduate ${role}`, 0.65], [`${role} Trainee`, 0.6]);
  return variants;
}

/** Titles that pass the title filter but are another job (the analysis marks them not relevant). */
const UNRELATED_TITLE_TEMPLATES: readonly ((role: string) => string)[] = [
  (role) => `${role} Trainer`,
  (role) => `${role} Recruiter`,
  (role) => `${role} Course Instructor`,
];

const DESCRIPTION_TEMPLATES: readonly ((title: string, company: string, skills: string) => string)[] = [
  (title, company, skills) =>
    `${company} is hiring a ${title} to join a growing team. You'll work daily with ${skills}…`,
  (title, company, skills) =>
    `As a ${title} at ${company}, you will own projects end to end. Must have: ${skills}…`,
  (title, company, skills) =>
    `We're looking for a ${title} with hands-on experience in ${skills}. Hybrid, ${company}…`,
];

// ---------- Seniority words (as analysis.py) ----------

const LEVEL_WORDS: Record<Exclude<SeniorityLevel, "unknown">, ReadonlySet<string>> = {
  intern: new Set(["intern", "interns", "internship", "trainee", "apprentice"]),
  junior: new Set([
    "junior", "jr", "fresher", "freshers", "graduate", "grad", "entry", "entry-level", "beginner", "associate",
  ]),
  mid: new Set(["mid", "mid-level", "intermediate", "experienced"]),
  senior: new Set(["senior", "sr", "lead", "principal", "staff", "head", "expert"]),
};

/** Words that describe the level, not the job: removed from recommended titles. */
const SENIORITY_WORDS = new Set([
  "junior", "jr", "senior", "sr", "fresher", "freshers", "graduate", "trainee", "entry", "entry-level",
  "mid", "mid-level", "experienced", "i", "ii", "iii", "iv",
]);
const WORK_MODE_WORDS = new Set(["remote", "hybrid", "onsite", "on-site", "wfh"]);
const LEVEL_PHRASES = /\b(entry[\s-]level|mid[\s-]level|work\s+from\s+home)\b/gi;

function wordKey(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9+#-]/g, "").replace(/^-+|-+$/g, "");
}

/** "fresher" → junior, "lead" → senior; null if the words name no level. */
export function levelForWord(text: string): SeniorityLevel | null {
  const words = text
    .replace(LEVEL_PHRASES, (match) => match.replace(/\s/g, "-"))
    .split(/\s+/)
    .map(wordKey);
  for (const level of ["intern", "junior", "senior", "mid"] as const) {
    if (words.some((word) => LEVEL_WORDS[level].has(word))) return level;
  }
  return null;
}

/** The code fallback: a level from title words only. */
function seniorityFromTitle(title: string): SeniorityLevel {
  const level = levelForWord(title.replace(/-/g, " ").replace("Sr.", "Sr"));
  return level ?? (/\b(I|1)\b/.test(title) ? "junior" : "unknown");
}

/** "Sr. Data Analyst - Bangalore (Hybrid)" → "Data Analyst". */
function normaliseTitle(title: string): string {
  const cut = title.replace(/\s*([-–—|:]|\(|\[|,).*$/, "").trim() || title;
  const words = cut
    .replace(LEVEL_PHRASES, " ")
    .split(/\s+/)
    .filter((word) => word && !SENIORITY_WORDS.has(wordKey(word)) && !WORK_MODE_WORDS.has(wordKey(word)));
  const stripped = words.join(" ").replace(/^[\s\-–,/|()]+|[\s\-–,/|()]+$/g, "");
  return (stripped || cut).split(/\s+/).join(" ");
}

// ---------- Postings and their analysis ----------

/** What the backend's pay analysis concludes about one posting. */
type PayKind = "disclosed" | "predicted" | "none";

/** A generated posting plus what the analysis steps would extract from it. */
export interface GeneratedPosting {
  posting: Posting;
  /** The batch analysis's reading (relevance, overseas, level, skills). */
  analysis: PostingAnalysis;
  payKind: PayKind;
  /** Detected period of a disclosed salary; null if not disclosed or excluded. */
  period: PayPeriod | null;
  /** Annualised disclosed midpoint in local currency; null if not disclosed or excluded. */
  annualLocal: number | null;
}

export interface MarketContext {
  role: string;
  location: string;
  country: string;
  localCurrency: string;
  requestedCurrency: string | null;
  /** The seniority the user asked for ("fresher"); never a search term. */
  requestedSeniority: string | null;
  /** ISO time the stats are computed at; postings are dated before it. */
  asOf: string;
  /** Seed for the generator (the run id). */
  seed: string;
  /** Scarce market: only a few postings, found after broadening to the whole country. */
  scarce: boolean;
  /** Adzuna has no postings for this country: nothing is generated. */
  unsupported: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function pickPeriod(random: Random, mix: CountryProfile["periodMix"]): PayPeriod {
  let roll = random();
  for (const [period, share] of mix) {
    if (roll < share) return period;
    roll -= share;
  }
  return "annual";
}

/** What kind of posting to generate: the role here, another job, or the role abroad. */
type PostingKind = "relevant" | "unrelated" | "overseas";

function shuffled<T>(random: Random, items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/** The LLM's level for a title: the title's words when they say, else a plausible reading of the ad. */
function analysedLevel(random: Random, title: string): SeniorityLevel {
  const fromTitle = seniorityFromTitle(title);
  if (fromTitle !== "unknown") return fromTitle;
  const roll = random();
  return roll < 0.45 ? "mid" : roll < 0.8 ? "unknown" : "junior";
}

export function generatePostings(context: MarketContext): GeneratedPosting[] {
  if (context.unsupported) return [];
  const random = createRandom(context.seed);
  const concentrated = CONCENTRATED_EMPLOYER.place.test(context.location);
  const profile = COUNTRY_PROFILES[context.country] ?? COUNTRY_PROFILES.us;
  const skillPool = skillPoolFor(context.role);
  const juniorAsked = context.requestedSeniority !== null && levelForWord(context.requestedSeniority) === "junior";
  const titles = titleVariantsFor(context.role, juniorAsked);
  const locations = context.scarce
    ? profile.cities
    : [context.location, context.location, context.location, `${context.location} (Hybrid)`];
  const relevantCount = context.scarce ? 7 : 40 + Math.floor(random() * 16);
  const unrelatedCount = context.scarce ? 1 : 3 + Math.floor(random() * 5);
  const overseasCount = context.scarce ? 3 : random() < 0.4 ? 1 : 0;
  const kinds = shuffled(random, [
    ...Array<PostingKind>(relevantCount).fill("relevant"),
    ...Array<PostingKind>(unrelatedCount).fill("unrelated"),
    ...Array<PostingKind>(overseasCount).fill("overseas"),
  ]);
  const asOf = new Date(context.asOf).getTime();
  const idBase = 4_700_000_000 + (hashString(context.seed) % 1_000_000) * 100;
  let forcedLeft = context.scarce ? 2 : 0; // scarce runs: the first 2 relevant ads disclose pay

  return kinds.map((kind, index): GeneratedPosting => {
    const [variant, payFactor] = pick(random, titles);
    const title = kind === "unrelated" ? pick(random, UNRELATED_TITLE_TEMPLATES)(context.role) : variant;
    const lead = concentrated && kind === "relevant" && random() < CONCENTRATED_EMPLOYER.share;
    const company = lead ? CONCENTRATED_EMPLOYER.name : random() < 0.04 ? null : pick(random, profile.companies);
    const daysOld = Math.floor(random() ** 1.6 * (context.scarce ? 80 : 30)); // skewed towards recent ads
    const hasDate = random() > 0.03;
    const created = hasDate
      ? new Date(asOf - daysOld * DAY_MS - Math.floor(random() * DAY_MS)).toISOString()
      : null;

    const pool = kind === "unrelated" ? GENERAL_SKILLS : skillPool;
    const picked = [...new Set(pool.filter(([, share]) => random() < share).map(([skill]) => skill))];
    const concrete = picked.length >= 2 ? picked : [...new Set([...picked, pool[0][0], pool[1][0]])];
    // What the model reads: concrete skills, the lead employer's own tool, and now and then a vague name.
    const skills = [
      ...(lead ? [CONCENTRATED_EMPLOYER.skill] : []),
      ...concrete,
      ...(random() < 0.18 ? [pick(random, VAGUE_EXTRAS)] : []),
      ...(random() < 0.12 ? [restatingSkillFor(context.role)] : []),
    ];

    // So the "based on only N postings" note shows, scarce runs force a couple of disclosed salaries.
    const forcedPay = kind === "relevant" && forcedLeft > 0;
    if (forcedPay) forcedLeft -= 1;
    const roll = forcedPay ? 0 : random();
    const payKind: PayKind = roll < 0.4 ? "disclosed" : roll < 0.8 ? "predicted" : "none";
    const annual = between(random, profile.salary.min, profile.salary.max) * payFactor;
    const period = payKind === "disclosed" ? pickPeriod(random, profile.periodMix) : null;
    // A few disclosed ranges are unusable (max > 8x min), as on real job boards.
    const ambiguous = payKind === "disclosed" && !forcedPay && random() < 0.06;

    let salaryMin: number | null = null;
    let salaryMax: number | null = null;
    if (payKind === "predicted") {
      salaryMin = roundTo(annual * 0.9, profile.salaryStep);
      salaryMax = roundTo(annual * 1.15, profile.salaryStep);
    } else if (payKind === "disclosed" && period) {
      const perPeriod = annual / PERIOD_MULTIPLIER[period];
      const step = Math.max(profile.salaryStep / PERIOD_MULTIPLIER[period], 1);
      salaryMin = roundTo(perPeriod * 0.9, step);
      salaryMax = ambiguous ? salaryMin * 10 : roundTo(perPeriod * 1.15, step);
    }
    const annualLocal =
      payKind === "disclosed" && !ambiguous && period && salaryMin !== null && salaryMax !== null
        ? ((salaryMin + salaryMax) / 2) * PERIOD_MULTIPLIER[period]
        : null;

    // Now and then the LLM skips a posting: code fills it in (relevant, level from title, no skills).
    const skipped = kind === "relevant" && !context.scarce && random() < 0.025;
    const id = String(idBase + index);
    const location = kind === "overseas" ? pick(random, profile.overseas) : pick(random, locations);
    const template = pick(random, DESCRIPTION_TEMPLATES);
    const payText = period && period !== "annual" ? ` Pay quoted ${PERIOD_TEXT[period]}.` : "";

    return {
      payKind,
      period: annualLocal === null ? null : period,
      annualLocal,
      analysis: skipped
        ? { id, relevant: true, overseas: false, seniority_level: seniorityFromTitle(title), skills: [], source: "code" }
        : {
            id,
            relevant: kind !== "unrelated",
            overseas: kind === "overseas",
            seniority_level: analysedLevel(random, title),
            skills,
            source: "llm",
          },
      posting: {
        id,
        title,
        company,
        location,
        created,
        description: template(title, company ?? "This employer", skills.slice(0, 3).join(", ")) + payText,
        salary_min: salaryMin,
        salary_max: salaryMax,
        salary_is_predicted: payKind === "predicted",
        contract_time: random() < 0.88 ? "full_time" : "contract",
        url: `https://example.com/mock-adzuna/${id}`,
      },
    };
  });
}

/** The postings every stat is computed on: relevant and not overseas. */
export function relevantPostings(generated: readonly GeneratedPosting[]): GeneratedPosting[] {
  return generated.filter((item) => item.analysis.relevant && !item.analysis.overseas);
}

// ---------- Skill filter (as analysis.filter_skills) ----------

const VAGUE_SKILLS = new Set([
  "ai", "artificial intelligence", "reporting", "reports", "analytics", "analysis", "cloud", "cloud computing",
  "communication", "communication skills", "problem solving", "problem-solving", "teamwork", "team player",
  "leadership", "stakeholder management", "attention to detail", "time management", "critical thinking",
  "interpersonal skills", "multitasking", "computer skills", "technical skills", "documentation", "research",
  "presentation skills", "collaboration", "adaptability", "self-motivated", "it", "technology", "programming",
  "coding", "software", "data", "management",
]);
const SKILL_MODIFIERS = new Set([
  "skills", "skill", "knowledge", "experience", "basic", "advanced", "strong", "good", "excellent",
  "proficiency", "expertise", "domain", "industry", "work",
]);
const STOP_WORDS = new Set(["a", "an", "and", "the", "of", "for", "in", "with", "to", "on", "at", "&"]);
const ROLE_SYNONYMS: Record<string, readonly string[]> = {
  engineer: ["development", "developer", "programming", "coding", "engineering"],
  developer: ["development", "engineer", "engineering", "programming", "coding"],
};

const tokens = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9+#]+/).filter(Boolean);

/** Same word up to its ending ("welder"~"welding"), or a plural. Short words must match exactly. */
function sameWord(a: string, b: string): boolean {
  if (a === b || a === `${b}s` || a === `${b}es` || b === `${a}s` || b === `${a}es`) return true;
  return a.length >= 6 && b.length >= 6 && a.slice(0, 4) === b.slice(0, 4);
}

function roleWords(titles: readonly string[]): Set<string> {
  const words = new Set(
    titles.flatMap(tokens).filter((word) => !SENIORITY_WORDS.has(word) && !WORK_MODE_WORDS.has(word) && !STOP_WORDS.has(word)),
  );
  for (const word of [...words]) for (const synonym of ROLE_SYNONYMS[word] ?? []) words.add(synonym);
  return words;
}

function restatesRole(skill: string, words: Set<string>): boolean {
  const skillWords = tokens(skill).filter((word) => !STOP_WORDS.has(word) && !SKILL_MODIFIERS.has(word));
  return skillWords.length > 0 && skillWords.every((word) => [...words].some((role) => sameWord(word, role)));
}

/**
 * Keeps concrete skills only: drops vague names and names that restate the role, in place.
 * Returns the dropped names, most common first (merge_analysis notes them).
 */
export function filterSkills(generated: readonly GeneratedPosting[], titlesSearched: readonly string[]): string[] {
  const words = roleWords(titlesSearched);
  const dropped = new Map<string, number>();
  for (const { analysis } of generated) {
    analysis.skills = analysis.skills.filter((skill) => {
      const drop = VAGUE_SKILLS.has(skill.toLowerCase().trim()) || restatesRole(skill, words);
      if (drop) dropped.set(skill, (dropped.get(skill) ?? 0) + 1);
      return !drop;
    });
  }
  return [...dropped.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** merge_analysis's skills note, when names were dropped. */
export function skillsDroppedNote(dropped: readonly string[]): string | null {
  if (dropped.length === 0) return null;
  const shown = dropped.slice(0, 5).join(", ") + (dropped.length > 5 ? ", …" : "");
  return `Skills: dropped ${dropped.length} vague or role-restating skill names (${shown})`;
}

// ---------- Batch analysis (parallel Send branches) ----------

const BATCH_SIZE = 25;
const LLM_SLOTS = 4; // MAX_LLM_CONCURRENCY: batches that run at once
const MIN_BATCH = 5; // below this, a call's overhead outweighs the parallelism

/**
 * Balanced batches of at most BATCH_SIZE postings, in posting order, with mock durations.
 * Every wave of LLM_SLOTS is filled (53 postings → 4 batches of 13-14, not 3 of 17-18).
 */
export function buildBatches(generated: readonly GeneratedPosting[], seed: string): BatchResult[] {
  if (generated.length === 0) return [];
  const random = createRandom(`${seed}:batches`);
  const byCap = Math.ceil(generated.length / BATCH_SIZE);
  const waves = Math.ceil(byCap / LLM_SLOTS);
  const count = Math.max(byCap, Math.min(waves * LLM_SLOTS, Math.ceil(generated.length / MIN_BATCH)));
  const base = Math.floor(generated.length / count);
  const extra = generated.length % count;
  const batches: BatchResult[] = [];
  let start = 0;
  for (let index = 1; index <= count; index += 1) {
    const size = base + (index <= extra ? 1 : 0);
    const postings = generated.slice(start, start + size).map((item) => item.analysis);
    start += size;
    batches.push({
      index,
      count,
      size,
      ms: 3600 + size * 120 + Math.floor(random() * 900),
      analysed_by_llm: postings.filter((item) => item.source === "llm").length,
      postings,
    });
  }
  return batches;
}

/** "Batch 2/4: 21 postings → 17 relevant, 0 overseas (7.6 s)", as analyse_batch writes it. */
export function batchNote(batch: BatchResult): string {
  const relevant = batch.postings.filter((item) => item.relevant && !item.overseas).length;
  const overseas = batch.postings.filter((item) => item.overseas).length;
  return (
    `Batch ${batch.index}/${batch.count}: ${batch.size} postings → ${relevant} relevant, ` +
    `${overseas} overseas (${(batch.ms / 1000).toFixed(1)} s)`
  );
}

/** The errors analyse_batch logs when the LLM skipped postings. */
export function batchErrors(batch: BatchResult): string[] {
  const skipped = batch.size - batch.analysed_by_llm;
  return skipped > 0
    ? [
        `analyse_batch ${batch.index}/${batch.count}: LLM skipped ${skipped} postings; ` +
          "kept as relevant, level from title, skills not read",
      ]
    : [];
}

/** "101 fetched → 92 unique → 74 after title filter → 74 analysed → 51 relevant (excluded: …)". */
export function funnelLine(funnel: NonNullable<Stats["funnel"]>): string {
  return (
    `${funnel.fetched} fetched → ${funnel.unique} unique → ${funnel.after_title_filter} after title filter → ` +
    `${funnel.analysed} analysed → ${funnel.relevant} relevant (excluded: ${funnel.excluded_overseas} overseas, ` +
    `${funnel.excluded_not_relevant} not relevant)`
  );
}

/** merge_analysis's note. */
export function mergeNote(generated: readonly GeneratedPosting[]): string {
  const kept = relevantPostings(generated).length;
  const overseas = generated.filter((item) => item.analysis.overseas).length;
  const unrelated = generated.filter((item) => !item.analysis.overseas && !item.analysis.relevant).length;
  return (
    `Relevance: ${generated.length} analysed → ${kept} relevant. Excluded ${overseas} overseas ` +
    `postings and ${unrelated} not relevant to the role.`
  );
}

// ---------- Stats (computed from postings, with evidence) ----------

/**
 * Records the posting ids behind each number as it is computed, like the backend's
 * Evidence class: a number can't be produced without its evidence.
 */
class EvidenceRecorder {
  readonly paths: Record<string, string[]> = {};

  count(path: string, ids: string[]): number {
    this.paths[path] = [...ids];
    return ids.length;
  }

  value<T>(path: string, value: T, ids: string[]): T {
    if (value !== null && value !== undefined) this.paths[path] = [...ids];
    return value;
  }
}

/** Linear-interpolated percentile of an ascending array ("inclusive" quartiles). */
export function percentile(sorted: readonly number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10000) / 10000;

/** Equal-width histogram over annual values; the last bucket includes its upper edge. */
function salaryBuckets(pairs: [id: string, value: number][], evidence: EvidenceRecorder, bucketCount = 6): SalaryBucket[] {
  if (pairs.length === 0) return [];
  const values = pairs.map(([, value]) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (low === high) {
    const ids = pairs.map(([id]) => id);
    return [{ min: low, max: high, count: evidence.count("pay.distribution.0.count", ids), posting_ids: ids }];
  }
  const width = (high - low) / bucketCount;
  return Array.from({ length: bucketCount }, (_, index) => {
    const start = low + index * width;
    const end = low + (index + 1) * width;
    const ids = pairs
      .filter(([, value]) => (value >= start && value < end) || (index === bucketCount - 1 && value === high))
      .map(([id]) => id);
    return {
      min: round2(start),
      max: round2(end),
      count: evidence.count(`pay.distribution.${index}.count`, ids),
      posting_ids: ids,
    };
  });
}

const PAY_HIGH = 20;
const PAY_MEDIUM = 8;
const COUNT_HIGH = 30;
const COUNT_MEDIUM = 10;
const LIMITED_POSTINGS = 10;
const OUTLOOK_MAX_POINTS: Record<OutlookSignal, number> = { kept: 2, share_7d: 2, distinct_employers: 2, pay_spread: 1 };
const RATING_BANDS: Record<OutlookRating, [number, number]> = {
  Favourable: [0, 2],
  Competitive: [3, 4],
  "Hard to fill": [5, 7],
};

/** (level, reason), exactly as the backend's confidence_for. */
export function confidenceFor(
  count: number,
  kind: ConfidenceKind,
  broadenedTwice = false,
  countryFallback = false,
): [Confidence, string] {
  const [high, medium] = kind === "pay" ? [PAY_HIGH, PAY_MEDIUM] : [COUNT_HIGH, COUNT_MEDIUM];
  const unit = kind === "pay" ? "disclosed salaries" : "postings";
  if (countryFallback) return ["Low", `${count} ${unit}, but country-wide postings stand in for the local market`];
  if (broadenedTwice) return ["Low", `${count} ${unit}, but the search had to be broadened twice`];
  if (count >= high) return ["High", `${count} ${unit} (High needs ${high}+)`];
  if (count >= medium) return ["Medium", `${count} ${unit} (Medium needs ${medium}-${high - 1})`];
  return ["Low", `only ${count} ${unit} (fewer than ${medium})`];
}

/** Demand points per signal: more, fresher, wider demand and wider pay spread = harder to hire. */
function outlookPoints(kept: number, share7d: number, distinctEmployers: number, paySpread: number | null) {
  return {
    kept: kept >= 100 ? 2 : kept >= 30 ? 1 : 0,
    share_7d: share7d >= 0.5 ? 2 : share7d >= 0.25 ? 1 : 0,
    distinct_employers: distinctEmployers >= 30 ? 2 : distinctEmployers >= 10 ? 1 : 0,
    pay_spread: paySpread !== null && paySpread >= 1.5 ? 1 : 0,
  };
}

/** The rating from the bands, with the backend's low-evidence guard. */
function outlookRating(
  kept: number,
  share7d: number,
  distinctEmployers: number,
  paySpread: number | null,
  broadened: boolean,
  countryFallback: boolean,
): OutlookAssessment {
  const points = outlookPoints(kept, share7d, distinctEmployers, paySpread);
  const total = Object.values(points).reduce((sum, value) => sum + value, 0);
  let rating: OutlookRating =
    (Object.keys(RATING_BANDS) as OutlookRating[]).find(
      (name) => RATING_BANDS[name][0] <= total && total <= RATING_BANDS[name][1],
    ) ?? "Hard to fill";
  const limited = kept < LIMITED_POSTINGS || countryFallback;
  let basis: string;
  if (!limited) {
    const spread = paySpread !== null ? `P75 is ${paySpread.toFixed(2)}x P25` : "no pay spread (too little pay data)";
    basis =
      `${total}/7 demand points: ${kept} postings, ${formatPercent(share7d)} posted in the last 7 days, ` +
      `${distinctEmployers} employers, ${spread}`;
  } else if (broadened || countryFallback) {
    rating = "Hard to fill";
    const where = countryFallback ? " (country-wide postings used as a proxy)" : "";
    basis = `Only ${kept} postings even after broadening${where}; rating based on limited data`;
  } else {
    rating = rating === "Favourable" ? "Competitive" : rating;
    basis = `Only ${kept} postings; rating based on limited data`;
  }
  return {
    rating,
    total_points: total,
    points,
    signals: { kept, share_7d: share7d, distinct_employers: distinctEmployers, pay_spread: paySpread },
    limited_data: limited,
    basis,
    max_points: { ...OUTLOOK_MAX_POINTS },
    rating_bands: { ...RATING_BANDS },
  };
}

function payStats(kept: readonly GeneratedPosting[], context: MarketContext, evidence: EvidenceRecorder): PayStats {
  const fx = fxConversion(context.localCurrency, context.requestedCurrency);
  const rate = fx?.rate ?? 1;
  const ids = (items: readonly GeneratedPosting[]): string[] => items.map((item) => item.posting.id);

  const disclosed = kept.filter((item) => item.payKind === "disclosed");
  const predicted = kept.filter((item) => item.payKind === "predicted");
  const noPay = kept.filter((item) => item.payKind === "none");
  const used = disclosed.filter((item) => item.annualLocal !== null);
  const excluded = disclosed.filter((item) => item.annualLocal === null);
  const pairs: [string, number][] = used.map((item) => [item.posting.id, (item.annualLocal ?? 0) * rate]);
  const usedIds = ids(used);

  // Every disclosed salary, as the pay stats read it (estimates and no-pay postings are absent).
  const byPosting: Record<string, PostingPay> = {};
  for (const item of disclosed) {
    const id = item.posting.id;
    byPosting[id] =
      item.annualLocal === null
        ? { period: null, annual: null, used: false }
        : {
            period: item.period,
            annual: evidence.value(`pay.by_posting.${id}.annual`, round2(item.annualLocal * rate), [id]),
            used: true,
          };
  }

  const periods: PayStats["periods"] = {};
  for (const period of ["hourly", "daily", "monthly", "annual"] as const) {
    const withPeriod = used.filter((item) => item.period === period);
    if (withPeriod.length > 0) periods[period] = evidence.count(`pay.periods.${period}`, ids(withPeriod));
  }

  const sorted = pairs.map(([, value]) => value).sort((a, b) => a - b);
  const q1 = percentile(sorted, 0.25);
  const q2 = percentile(sorted, 0.5);
  const q3 = percentile(sorted, 0.75);
  const spread =
    sorted.length >= 2 && q1 !== null && q3 !== null && q1 > 0 ? Math.round((q3 / q1) * 1000) / 1000 : null;
  const share = kept.length === 0 ? 0 : disclosed.length / kept.length;

  return {
    currency: fx ? fx.to_currency : context.localCurrency,
    period: "annual",
    disclosed_count: evidence.count("pay.disclosed_count", ids(disclosed)),
    predicted_only_count: evidence.count("pay.predicted_only_count", ids(predicted)),
    no_pay_count: evidence.count("pay.no_pay_count", ids(noPay)),
    disclosure_share: kept.length === 0 ? 0 : evidence.value("pay.disclosure_share", round4(share), ids(kept)),
    used_count: evidence.count("pay.used_count", usedIds),
    excluded_implausible: evidence.count("pay.excluded_implausible", ids(excluded)),
    periods,
    p25: evidence.value("pay.p25", q1 === null ? null : round2(q1), usedIds),
    median: evidence.value("pay.median", q2 === null ? null : round2(q2), usedIds),
    p75: evidence.value("pay.p75", q3 === null ? null : round2(q3), usedIds),
    spread: evidence.value("pay.spread", spread, usedIds),
    distribution: salaryBuckets(pairs, evidence),
    fx,
    note:
      used.length > 0 && used.length < PAY_MEDIUM
        ? `based on only ${used.length} postings`
        : used.length === 0
          ? "no disclosed pay"
          : null,
    by_posting: byPosting,
  };
}

/** Employer key: case-insensitive name, or "(unknown)" when the posting names none. */
const employerOf = (posting: Posting): string => posting.company?.trim().toLowerCase() || "(unknown)";

/**
 * Top skills (each once per posting), ranked by distinct employers, then postings, then name, so
 * one employer's many ads can't make the top skill; and how many postings had any skill read.
 */
function skillStats(kept: readonly GeneratedPosting[], evidence: EvidenceRecorder): [SkillCount[], number] {
  const bySkill = new Map<string, string[]>();
  const withSkills: string[] = [];
  for (const { posting, analysis } of kept) {
    if (analysis.skills.length === 0) continue;
    withSkills.push(posting.id);
    for (const skill of new Set(analysis.skills)) bySkill.set(skill, [...(bySkill.get(skill) ?? []), posting.id]);
  }
  const employerById = new Map(kept.map(({ posting }) => [posting.id, employerOf(posting)]));
  const employers = (ids: readonly string[]): number => new Set(ids.map((id) => employerById.get(id))).size;
  const ranked = [...bySkill.entries()]
    .sort(
      (a, b) =>
        employers(b[1]) - employers(a[1]) ||
        b[1].length - a[1].length ||
        a[0].toLowerCase().localeCompare(b[0].toLowerCase()),
    )
    .slice(0, 10);
  const skills = ranked.map(([skill, ids], index) => {
    const count = evidence.count(`skills.${index}.count`, ids);
    return {
      skill,
      count,
      employers: evidence.value(`skills.${index}.employers`, employers(ids), ids),
      share: evidence.value(`skills.${index}.share`, round4(count / kept.length), ids),
      posting_ids: ids,
    };
  });
  return [skills, evidence.count("postings_with_skills", withSkills)];
}

/** Share of relevant postings at the level the user asked for; null if no level was asked. */
function seniorityStats(
  kept: readonly GeneratedPosting[],
  requested: string | null,
  evidence: EvidenceRecorder,
): SeniorityStats | null {
  const level = requested ? levelForWord(requested) : null;
  if (level === null || kept.length === 0) return null;
  const byLevel: Record<SeniorityLevel, string[]> = { intern: [], junior: [], mid: [], senior: [], unknown: [] };
  for (const { posting, analysis } of kept) byLevel[analysis.seniority_level].push(posting.id);
  const matched = byLevel[level];
  const counts = {} as Record<SeniorityLevel, number>;
  for (const name of Object.keys(byLevel) as SeniorityLevel[]) {
    counts[name] = evidence.count(`seniority.counts.${name}`, byLevel[name]);
  }
  const share = round4(matched.length / kept.length);
  return {
    requested: requested ?? "",
    level,
    counts,
    matched: evidence.count("seniority.matched", matched),
    share_requested: matched.length > 0 ? evidence.value("seniority.share_requested", share, matched) : 0,
  };
}

/** Round P25–P75 for a job ad: INR in lakhs (one decimal), others to 1k (5k above 100k). */
function roundBand(low: number, high: number, currency: string): [number, number, string] {
  if (currency === "INR") {
    const lo = Math.round(low / 1e4) / 10;
    const hi = Math.round(high / 1e4) / 10;
    const text = lo === hi ? `INR ${lo.toFixed(1)} lakh` : `INR ${lo.toFixed(1)}–${hi.toFixed(1)} lakh`;
    return [lo * 1e5, hi * 1e5, `${text} per year`];
  }
  const step = high >= 100_000 ? 5_000 : 1_000;
  const lo = Math.round(low / step) * step;
  const hi = Math.round(high / step) * step;
  const k = (value: number): string => `${Math.round(value / 1000).toLocaleString("en-US")}k`;
  const text = lo === hi ? `${currency} ${k(lo)}` : `${currency} ${k(lo)}–${k(hi)}`;
  return [lo, hi, `${text} per year`];
}

/** Title, salary band and lead skills, all from computed numbers. */
function recommendationStats(
  kept: readonly GeneratedPosting[],
  pay: PayStats,
  payConfidence: Confidence,
  skills: readonly SkillCount[],
  evidence: EvidenceRecorder,
): RecommendationStats {
  const groups = new Map<string, { spellings: Map<string, number>; ids: string[] }>();
  for (const { posting } of kept) {
    const name = normaliseTitle(posting.title);
    const group = groups.get(name.toLowerCase()) ?? { spellings: new Map<string, number>(), ids: [] };
    group.spellings.set(name, (group.spellings.get(name) ?? 0) + 1);
    group.ids.push(posting.id);
    groups.set(name.toLowerCase(), group);
  }
  // Most postings first; ties go to the shorter title, then alphabetical.
  const best = [...groups.entries()].sort(
    ([keyA, a], [keyB, b]) => b.ids.length - a.ids.length || keyA.length - keyB.length || keyA.localeCompare(keyB),
  )[0];
  const jobTitle = best ? [...best[1].spellings.entries()].sort((a, b) => b[1] - a[1])[0][0] : null;
  const jobTitleCount = best ? evidence.count("recommendation.job_title_count", best[1].ids) : 0;

  let low: number | null = null;
  let high: number | null = null;
  let band: string | null = null;
  if (pay.p25 !== null && pay.p75 !== null) {
    const usedIds = evidence.paths["pay.median"] ?? [];
    [low, high, band] = roundBand(pay.p25, pay.p75, pay.currency);
    evidence.value("recommendation.salary_low", low, usedIds);
    evidence.value("recommendation.salary_high", high, usedIds);
    if (payConfidence === "Low") band += ` (low confidence: ${pay.used_count} postings)`;
  }
  return {
    job_title: jobTitle,
    job_title_count: jobTitleCount,
    salary_band: band,
    salary_low: low,
    salary_high: high,
    lead_skills: skills
      .filter((skill) => skill.count >= 2)
      .slice(0, 5)
      .map((skill) => skill.skill),
  };
}

/** How the search went, which the stats' confidence and outlook guard depend on. */
export interface FetchOutcome {
  fetchAttempts: number; // 1 = first search only, 3 = broadened twice
  countryFallback: boolean;
  postingsFetched: number; // raw, across attempts
  postingsUnique: number; // after dedupe, across attempts
}

const CONCENTRATION_SHARE = 0.2;

/** The top employer, if it posted more than 20% of the relevant postings. */
function employerConcentration(
  top: Stats["top_employers"],
  relevant: number,
  evidence: EvidenceRecorder,
): EmployerConcentration | null {
  const lead = top[0];
  if (!lead || !relevant || lead.count / relevant <= CONCENTRATION_SHARE) return null;
  return {
    name: lead.name,
    count: evidence.count("employer_concentration.count", lead.posting_ids),
    share: evidence.value("employer_concentration.share", round4(lead.count / relevant), lead.posting_ids),
  };
}

export function computeStats(generated: readonly GeneratedPosting[], context: MarketContext, fetch: FetchOutcome): Stats {
  const evidence = new EvidenceRecorder();
  // Overseas and not-relevant postings are excluded from every stat, and counted.
  const kept = relevantPostings(generated);
  const overseas = generated.filter((item) => item.analysis.overseas).map((item) => item.posting.id);
  const unrelated = generated
    .filter((item) => !item.analysis.overseas && !item.analysis.relevant)
    .map((item) => item.posting.id);
  const allIds = generated.map((item) => item.posting.id); // every kept posting is analysed
  const postings = kept.map((item) => item.posting);
  const relevant = evidence.count("postings_relevant", postings.map((posting) => posting.id));

  // Recency: cumulative buckets, plus older and unknown dates.
  const asOfMs = new Date(context.asOf).getTime();
  const dated = postings.filter((posting) => posting.created !== null);
  const age = (posting: Posting): number => asOfMs - new Date(posting.created ?? 0).getTime();
  const within = (days: number): string[] =>
    dated.filter((posting) => age(posting) <= days * DAY_MS).map((posting) => posting.id);
  const le7 = within(7);
  const share7d = dated.length === 0 ? 0 : round4(le7.length / dated.length);
  const recency: Stats["recency"] = {
    le_7d: evidence.count("recency.le_7d", le7),
    le_14d: evidence.count("recency.le_14d", within(14)),
    le_30d: evidence.count("recency.le_30d", within(30)),
    older: evidence.count(
      "recency.older",
      dated.filter((posting) => age(posting) > 30 * DAY_MS).map((posting) => posting.id),
    ),
    unknown_date: evidence.count(
      "recency.unknown_date",
      postings.filter((posting) => posting.created === null).map((posting) => posting.id),
    ),
    share_7d: dated.length === 0 ? 0 : evidence.value("recency.share_7d", share7d, dated.map((posting) => posting.id)),
  };

  // Employers: grouped case-insensitively; top 5 by count.
  const groups = new Map<string, { name: string; ids: string[] }>();
  const unknownEmployer: string[] = [];
  for (const posting of postings) {
    if (!posting.company?.trim()) {
      unknownEmployer.push(posting.id);
      continue;
    }
    const key = posting.company.trim().toLowerCase();
    const group = groups.get(key) ?? { name: posting.company.trim(), ids: [] };
    group.ids.push(posting.id);
    groups.set(key, group);
  }
  const ranked = [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name));
  const topEmployers = ranked.slice(0, 5).map((group, index) => ({
    name: group.name,
    count: evidence.count(`top_employers.${index}.count`, group.ids),
    posting_ids: group.ids,
  }));
  const distinct =
    groups.size === 0 ? 0 : evidence.value("distinct_employers", groups.size, ranked.flatMap((group) => group.ids));

  const pay = payStats(kept, context, evidence);
  const [skills, withSkills] = skillStats(kept, evidence);

  const broadened = fetch.fetchAttempts > 1;
  const twice = fetch.fetchAttempts - 1 >= 2;
  const [demand, demandWhy] = confidenceFor(relevant, "demand", twice, fetch.countryFallback);
  const [payLevel, payWhy] = confidenceFor(pay.used_count, "pay", twice, fetch.countryFallback);
  const [skillsLevel, skillsWhy] = confidenceFor(withSkills, "skills", twice, fetch.countryFallback);
  const [outlookLevel, outlookWhy] = confidenceFor(relevant, "outlook", twice, fetch.countryFallback);
  const outlook = outlookRating(relevant, recency.share_7d, distinct, pay.spread, broadened, fetch.countryFallback);

  const signalSources = {
    kept: "postings_relevant",
    share_7d: "recency.share_7d",
    distinct_employers: "distinct_employers",
    pay_spread: "pay.spread",
  } as const;
  for (const [signal, source] of Object.entries(signalSources)) {
    if (evidence.paths[source]) evidence.paths[`outlook.signals.${signal}`] = evidence.paths[source];
  }

  return {
    as_of: context.asOf,
    postings_fetched: fetch.postingsFetched,
    postings_relevant: relevant,
    recency,
    top_employers: topEmployers,
    distinct_employers: distinct,
    unknown_employer: evidence.count("unknown_employer", unknownEmployer),
    pay,
    confidence: {
      demand,
      pay: payLevel,
      skills: skillsLevel,
      outlook: outlookLevel,
      reasons: { demand: demandWhy, pay: payWhy, skills: skillsWhy, outlook: outlookWhy },
    },
    outlook,
    excluded_overseas: evidence.count("excluded_overseas", overseas),
    excluded_not_relevant: evidence.count("excluded_not_relevant", unrelated),
    funnel: {
      fetched: fetch.postingsFetched,
      unique: fetch.postingsUnique,
      after_title_filter: evidence.count("funnel.after_title_filter", allIds),
      analysed: evidence.count("funnel.analysed", allIds),
      relevant: evidence.count("funnel.relevant", postings.map((posting) => posting.id)),
      excluded_overseas: evidence.count("funnel.excluded_overseas", overseas),
      excluded_not_relevant: evidence.count("funnel.excluded_not_relevant", unrelated),
    },
    employer_concentration: employerConcentration(topEmployers, relevant, evidence),
    skills,
    postings_with_skills: withSkills,
    seniority: seniorityStats(kept, context.requestedSeniority, evidence),
    recommendation: recommendationStats(kept, pay, payLevel, skills, evidence),
    evidence: evidence.paths,
  };
}

// ---------- Brief (wording templated; numbers, confidence and keys from stats) ----------

const LEVEL_ORDER: Record<Confidence, number> = { Low: 0, Medium: 1, High: 2 };
const NO_BAND = "Not enough disclosed pay to suggest a band";

function lowest(levels: Confidence[]): Confidence {
  return levels.reduce<Confidence>((low, level) => (LEVEL_ORDER[level] < LEVEL_ORDER[low] ? level : low), "High");
}

/** A fact's level: its dimension's, lowered to what its own posting count supports. */
function factConfidence(stats: Stats, dimension: "demand" | "pay" | "skills", ownCount?: number): Confidence {
  const level = stats.confidence[dimension];
  if (ownCount === undefined) return level;
  return lowest([level, confidenceFor(ownCount, dimension === "skills" ? "skills" : "demand")[0]]);
}

/** The fact keys the brief may cite, with their confidence (as brief_facts). */
function factLevels(stats: Stats): Map<string, Confidence> {
  const facts = new Map<string, Confidence>();
  const demand = factConfidence(stats, "demand");
  const pay = factConfidence(stats, "pay");
  facts.set("postings_relevant", demand);
  if (stats.excluded_overseas) facts.set("excluded_overseas", demand);
  facts.set("recency.share_7d", demand);
  facts.set("distinct_employers", demand);
  stats.top_employers.slice(0, 3).forEach((employer, index) => {
    facts.set(`top_employers.${index}.count`, factConfidence(stats, "demand", employer.count));
  });
  if (stats.pay.median !== null && stats.pay.p25 !== null && stats.pay.p75 !== null) {
    facts.set("pay.median", pay);
    facts.set("pay.p25", pay);
  }
  facts.set("pay.disclosure_share", pay);
  stats.skills.slice(0, 5).forEach((skill, index) => {
    facts.set(`skills.${index}.count`, factConfidence(stats, "skills", skill.employers));
  });
  for (const key of [...facts.keys()]) if (!stats.evidence[key]?.length) facts.delete(key);
  return facts;
}

/** Keep only cited keys that are facts; confidence = lowest of them; postings = union of their ids. */
function groundInsight(finding: string, keys: string[], stats: Stats, facts: Map<string, Confidence>): Insight | null {
  const valid = keys.filter((key) => facts.has(key));
  if (valid.length === 0) return null;
  const ids = new Set(valid.flatMap((key) => stats.evidence[key]));
  return {
    finding,
    evidence_keys: valid,
    confidence: lowest(valid.map((key) => facts.get(key) ?? "Low")),
    postings_behind: ids.size,
  };
}

/** Written in code: one employer posted more than 20% of the relevant postings. */
function concentrationInsight(stats: Stats): Insight | null {
  const concentration = stats.employer_concentration;
  if (!concentration) return null;
  return {
    finding:
      `${concentration.name} posted ${concentration.count} of ${stats.postings_relevant} relevant postings ` +
      `(${formatPercent(concentration.share)}), so counts lean on one employer`,
    evidence_keys: ["employer_concentration.share"],
    confidence: stats.confidence.demand,
    postings_behind: concentration.count,
  };
}

/** Written in code: the share of postings at the level the user asked for. */
function seniorityInsight(stats: Stats): Insight | null {
  const seniority = stats.seniority;
  if (!seniority || !stats.postings_relevant) return null;
  const lead = seniority.share_requested < 0.25 ? "Only " : "";
  return {
    finding:
      `${lead}${formatPercent(seniority.share_requested)} of relevant postings (${seniority.matched} of ` +
      `${stats.postings_relevant}) target ${seniority.level}-level candidates ('${seniority.requested}' requested)`,
    evidence_keys: seniority.matched ? ["seniority.share_requested"] : [],
    confidence: stats.confidence.demand,
    postings_behind: seniority.matched,
  };
}

/** The "LLM" findings: each one cites the fact keys whose numbers it uses. */
function draftFindings(stats: Stats, countryName: string): [finding: string, keys: string[]][] {
  const money = (value: number): string => formatMoney(value, stats.pay.currency);
  const { pay, recency } = stats;
  const [first, second] = stats.top_employers;
  const skills = stats.skills.slice(0, 3);
  const drafts: [string, string[]][] = [
    [
      `${stats.postings_relevant} of ${stats.funnel?.after_title_filter ?? stats.postings_relevant} postings ` +
        `were relevant to the role; ${formatPercent(recency.share_7d)} of dated postings appeared in the last ` +
        `7 days (${recency.le_7d} postings).`,
      ["postings_relevant", "recency.share_7d"],
    ],
  ];
  // Only worth saying when an employer posts more than once.
  if (first && second && first.count >= 2) {
    drafts.push([
      `${first.name} (${plural(first.count, "posting")}) and ${second.name} (${second.count}) post the most, out of ` +
        `${stats.distinct_employers} employers hiring.`,
      ["top_employers.0.count", "top_employers.1.count", "distinct_employers"],
    ]);
  }
  if (pay.median !== null && pay.p25 !== null && pay.p75 !== null) {
    drafts.push([
      `Disclosed pay centres on ${money(pay.median)} a year, with the middle half between ${money(pay.p25)} ` +
        `and ${money(pay.p75)}${pay.spread !== null ? `; P75 is ${pay.spread.toFixed(2)}x P25` : ""}` +
        `${pay.note ? ` (${pay.note})` : ""}.`,
      ["pay.median", "pay.p25"],
    ]);
  }
  if (skills.length >= 3) {
    drafts.push([
      `${skills[0].skill} is asked for in ${skills[0].count} postings from ` +
        `${plural(skills[0].employers, "employer")}, followed by ${skills[1].skill} (${skills[1].count} postings) ` +
        `and ${skills[2].skill} (${skills[2].count}).`,
      ["skills.0.count", "skills.1.count", "skills.2.count"],
    ]);
  }
  drafts.push(
    stats.excluded_overseas
      ? [
          `${plural(stats.excluded_overseas, "posting")} ${stats.excluded_overseas === 1 ? "was a job" : "were for jobs"} ` +
            `outside ${countryName} and ${stats.excluded_overseas === 1 ? "was" : "were"} excluded.`,
          ["excluded_overseas"],
        ]
      : [
          `${formatPercent(pay.disclosure_share)} of postings disclose pay (${pay.disclosed_count} postings); ` +
            `${pay.predicted_only_count} more show only Adzuna estimates, which are not used.`,
          ["pay.disclosure_share"],
        ],
  );
  return drafts;
}

export function buildBrief(context: MarketContext, stats: Stats, runNotes: BriefRunNotes, countryName: string): MarketBrief {
  const money = (value: number): string => formatMoney(value, stats.pay.currency);
  const { pay, recency } = stats;
  const facts = factLevels(stats);
  const insights = draftFindings(stats, countryName)
    .map(([finding, keys]) => groundInsight(finding, keys, stats, facts))
    .filter((insight): insight is Insight => insight !== null)
    .slice(0, 5);
  for (const extra of [concentrationInsight(stats), seniorityInsight(stats)]) {
    if (extra) insights.push(extra);
  }

  const skills = stats.skills.slice(0, 3);
  const payClause =
    pay.median !== null
      ? `Where pay is disclosed (${plural(pay.used_count, "usable salary", "usable salaries")}), the median is ${money(pay.median)} a year.`
      : "Too few postings disclose pay to give a range.";
  if (stats.postings_relevant === 0) {
    return {
      role: context.role,
      location: context.location,
      summary: `No job postings could be fetched for ${context.role} in ${context.location}, so there is no market data to report.`,
      insights: [],
      recommendations: { job_title: context.role, salary_band: NO_BAND, lead_skills: [] },
      hiring_outlook: { rating: stats.outlook.rating, reason: stats.outlook.basis },
      run_notes: runNotes,
    };
  }
  const demandClause =
    stats.outlook.limited_data && runNotes.fetch_attempts > 1
      ? `Postings for ${context.role} in ${context.location} are scarce: even after broadening, only ${stats.postings_relevant} relevant postings were found.`
      : `${context.role} hiring in ${context.location} is active, with ${stats.postings_relevant} relevant postings and ${recency.le_7d} in the past week.`;
  const rec = stats.recommendation;

  return {
    role: context.role,
    location: context.location,
    summary: `${demandClause} ${payClause}${skills.length > 0 ? ` Employers most often ask for ${skills.map((skill) => skill.skill).join(", ")}.` : ""}`,
    insights,
    recommendations: {
      job_title: rec?.job_title ?? context.role,
      salary_band: rec?.salary_band ?? NO_BAND,
      lead_skills: rec?.lead_skills ?? [],
    },
    hiring_outlook: {
      // Copied from the stats in code; with limited data the reason is the basis, word for word.
      rating: stats.outlook.rating,
      reason: stats.outlook.limited_data
        ? stats.outlook.basis
        : `${stats.postings_relevant} postings from ${stats.distinct_employers} employers, ` +
          `${formatPercent(recency.share_7d)} of them posted in the last week.`,
    },
    run_notes: runNotes,
  };
}
