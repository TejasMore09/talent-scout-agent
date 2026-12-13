/**
 * Realistic, deterministic fixture data for mock mode.
 *
 * Postings are generated from a seed (the run id), then stats, skills and the brief
 * are computed from those postings the same way the backend does it. That way every
 * number in a mock brief matches its evidence table. Mock-only: the real numbers
 * come from the Python backend.
 */
import { formatMoney, formatPercent, plural } from "@/lib/format";
import type {
  BriefRunNotes,
  Confidence,
  MarketBrief,
  OutlookRating,
  Posting,
  SalaryBucket,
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
  /** Typical annual pay range (local currency) for a mid-level professional role. */
  salary: { min: number; max: number };
  /** Rounding unit for generated salaries. */
  salaryStep: number;
}

const COUNTRY_PROFILES: Record<string, CountryProfile> = {
  in: {
    currency: "INR",
    companies: [
      "Flipkart", "Swiggy", "Razorpay", "PhonePe", "Infosys", "Accenture", "Deloitte",
      "Myntra", "Fractal Analytics", "Mu Sigma", "Walmart Global Tech", "Tata Consultancy Services",
      "Target India", "Meesho", "Zeta",
    ],
    salary: { min: 600_000, max: 2_600_000 },
    salaryStep: 10_000,
  },
  us: {
    currency: "USD",
    companies: [
      "Dell Technologies", "Oracle", "Indeed", "Charles Schwab", "Visa", "H-E-B", "Q2",
      "Expedia Group", "Bumble", "Atlassian", "IBM", "Tesla", "Whole Foods Market", "Workrise",
    ],
    salary: { min: 85_000, max: 175_000 },
    salaryStep: 1_000,
  },
  gb: {
    currency: "GBP",
    companies: [
      "Monzo", "Deliveroo", "HSBC", "Barclays", "Ocado Technology", "BBC", "Revolut", "Sky",
      "Wise", "Lloyds Banking Group", "Sainsbury's", "Arcadis",
    ],
    salary: { min: 38_000, max: 92_000 },
    salaryStep: 500,
  },
};

/** Lower-case place names used to guess the country when the user didn't pick one. */
const PLACE_TO_COUNTRY: Record<string, string> = {
  bangalore: "in", bengaluru: "in", mumbai: "in", pune: "in", hyderabad: "in", delhi: "in",
  chennai: "in", india: "in", gurgaon: "in", noida: "in",
  texas: "us", austin: "us", dallas: "us", houston: "us", "new york": "us", seattle: "us",
  "san francisco": "us", california: "us", chicago: "us", boston: "us",
  london: "gb", manchester: "gb", edinburgh: "gb", bristol: "gb", leeds: "gb",
};

export function inferCountry(location: string | null): string {
  const text = (location ?? "").toLowerCase();
  const match = Object.entries(PLACE_TO_COUNTRY).find(([place]) => text.includes(place));
  return match ? match[1] : "us";
}

export function currencyForCountry(country: string): string {
  return (COUNTRY_PROFILES[country] ?? COUNTRY_PROFILES.us).currency;
}

/** A skill and the share of postings that typically mention it. */
type SkillWeight = readonly [skill: string, share: number];

const DATA_SKILLS: readonly SkillWeight[] = [
  ["SQL", 0.78], ["Python", 0.56], ["Excel", 0.5], ["Power BI", 0.42], ["Tableau", 0.32],
  ["Stakeholder communication", 0.3], ["Statistics", 0.26], ["A/B testing", 0.15],
  ["Snowflake", 0.12], ["Looker", 0.11], ["dbt", 0.09],
];
const ENGINEERING_SKILLS: readonly SkillWeight[] = [
  ["TypeScript", 0.52], ["AWS", 0.46], ["React", 0.44], ["Python", 0.4], ["SQL", 0.34],
  ["Docker", 0.31], ["CI/CD", 0.3], ["Microservices", 0.27], ["Kubernetes", 0.25],
  ["Java", 0.22], ["Go", 0.14],
];
const GENERAL_SKILLS: readonly SkillWeight[] = [
  ["Communication", 0.56], ["Stakeholder management", 0.5], ["Project management", 0.41],
  ["Excel", 0.4], ["Agile", 0.35], ["Leadership", 0.3], ["Jira", 0.24], ["Budgeting", 0.2],
  ["Reporting", 0.18],
];

function skillPoolFor(role: string): readonly SkillWeight[] {
  const text = role.toLowerCase();
  if (/data|analyst|analytics|bi\b/.test(text)) return DATA_SKILLS;
  if (/engineer|developer|software|devops|programmer/.test(text)) return ENGINEERING_SKILLS;
  return GENERAL_SKILLS;
}

/** Title variants and how senior each one pays relative to the base range. */
function titleVariantsFor(role: string): readonly (readonly [title: string, payFactor: number])[] {
  return [
    [role, 1], [role, 1], [`Senior ${role}`, 1.3], [`Senior ${role}`, 1.3],
    [`${role} II`, 1.12], [`Lead ${role}`, 1.5], [`Junior ${role}`, 0.72], [`Associate ${role}`, 0.8],
  ];
}

const DESCRIPTION_TEMPLATES: readonly ((title: string, company: string, skills: string) => string)[] = [
  (title, company, skills) =>
    `${company} is hiring a ${title} to join a growing team. You'll work daily with ${skills}…`,
  (title, company, skills) =>
    `As a ${title} at ${company}, you will own projects end to end. Must have: ${skills}…`,
  (title, company, skills) =>
    `We're looking for a ${title} with hands-on experience in ${skills}. Hybrid, ${company}…`,
];

// ---------- Postings ----------

/** A generated posting plus the skills the analysis step would extract from it. */
export interface GeneratedPosting {
  posting: Posting;
  skills: string[];
}

export interface MarketContext {
  role: string;
  location: string;
  country: string;
  currency: string;
  /** ISO time the run started; postings are dated in the 30 days before it. */
  asOf: string;
  /** Seed for the generator (the run id). */
  seed: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

export function generatePostings(context: MarketContext): GeneratedPosting[] {
  const random = createRandom(context.seed);
  const profile = COUNTRY_PROFILES[context.country] ?? COUNTRY_PROFILES.us;
  const skillPool = skillPoolFor(context.role);
  const titles = titleVariantsFor(context.role);
  const locations = [context.location, context.location, context.location, `${context.location} (Hybrid)`];
  const count = 44 + Math.floor(random() * 18);
  const asOf = new Date(context.asOf).getTime();

  return Array.from({ length: count }, (_, index): GeneratedPosting => {
    const [title, payFactor] = pick(random, titles);
    const company = pick(random, profile.companies);
    const daysOld = Math.floor(random() ** 1.6 * 30); // skewed towards recent ads
    const created = new Date(asOf - daysOld * DAY_MS - Math.floor(random() * DAY_MS)).toISOString();

    const skills = skillPool.filter(([, share]) => random() < share).map(([skill]) => skill);
    if (skills.length < 2) skills.push(skillPool[0][0], skillPool[1][0]);
    const uniqueSkills = [...new Set(skills)];

    const salaryKind = random(); // < 0.38 disclosed, < 0.8 Adzuna estimate, else none
    const base = between(random, profile.salary.min, profile.salary.max) * payFactor;
    const hasSalary = salaryKind < 0.8;
    const salaryMin = hasSalary ? roundTo(base * 0.9, profile.salaryStep) : null;
    const salaryMax = hasSalary ? roundTo(base * 1.15, profile.salaryStep) : null;

    const template = pick(random, DESCRIPTION_TEMPLATES);
    const id = String(4_700_000_000 + hashString(`${context.seed}-${index}`) % 99_999_999);

    return {
      skills: uniqueSkills,
      posting: {
        id,
        title,
        company,
        location: pick(random, locations),
        created,
        description: template(title, company, uniqueSkills.slice(0, 3).join(", ")),
        salary_min: salaryMin,
        salary_max: salaryMax,
        salary_is_predicted: hasSalary && salaryKind >= 0.38,
        contract_time: random() < 0.88 ? "full_time" : "contract",
        url: `https://example.com/mock-adzuna/${id}`,
      },
    };
  });
}

// ---------- Stats (computed from postings) ----------

/** Linear-interpolated percentile of an ascending array. */
export function percentile(sorted: readonly number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/** Splits values into `bucketCount` equal-width buckets between their min and max. */
export function histogram(values: readonly number[], bucketCount = 6): SalaryBucket[] {
  if (values.length === 0) return [];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const width = Math.max((high - low) / bucketCount, 1);
  const buckets: SalaryBucket[] = Array.from({ length: bucketCount }, (_, index) => ({
    min: Math.round(low + index * width),
    max: Math.round(low + (index + 1) * width),
    count: 0,
  }));
  for (const value of values) {
    const index = Math.min(Math.floor((value - low) / width), bucketCount - 1);
    buckets[index].count += 1;
  }
  return buckets;
}

/** Evidence-count confidence, the same rule the backend applies. */
export function confidenceFor(evidenceCount: number): Confidence {
  if (evidenceCount >= 30) return "High";
  if (evidenceCount >= 12) return "Medium";
  return "Low";
}

/** Midpoint of a disclosed salary (Adzuna estimates are never counted as disclosed). */
function disclosedMidpoint(posting: Posting): number | null {
  if (posting.salary_is_predicted || posting.salary_min === null || posting.salary_max === null) {
    return null;
  }
  return (posting.salary_min + posting.salary_max) / 2;
}

export function computeStats(
  generated: readonly GeneratedPosting[],
  droppedAsIrrelevant: number,
  currency: string,
  asOf: string,
): Stats {
  const postings = generated.map((item) => item.posting);
  const relevant = postings.length;
  const asOfMs = new Date(asOf).getTime();
  const ageInDays = (posting: Posting): number =>
    posting.created ? (asOfMs - new Date(posting.created).getTime()) / DAY_MS : Infinity;

  const employerCounts = new Map<string, number>();
  for (const posting of postings) {
    if (posting.company) employerCounts.set(posting.company, (employerCounts.get(posting.company) ?? 0) + 1);
  }
  const topEmployers = [...employerCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);

  const disclosed = postings
    .map(disclosedMidpoint)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);

  const roundPay = (value: number | null): number | null => (value === null ? null : Math.round(value));

  return {
    postings_fetched: relevant + droppedAsIrrelevant,
    postings_relevant: relevant,
    recency: {
      le_7d: postings.filter((posting) => ageInDays(posting) <= 7).length,
      le_14d: postings.filter((posting) => ageInDays(posting) <= 14).length,
      le_30d: postings.filter((posting) => ageInDays(posting) <= 30).length,
    },
    top_employers: topEmployers,
    pay: {
      currency,
      period: "annual",
      disclosed_count: disclosed.length,
      disclosure_share: relevant === 0 ? 0 : disclosed.length / relevant,
      median: roundPay(percentile(disclosed, 0.5)),
      p25: roundPay(percentile(disclosed, 0.25)),
      p75: roundPay(percentile(disclosed, 0.75)),
      distribution: histogram(disclosed),
    },
    confidence: {
      demand: confidenceFor(relevant),
      pay: confidenceFor(disclosed.length),
      skills: confidenceFor(relevant),
    },
  };
}

/** Counts each skill once per posting; returns the top skills, most mentioned first. */
export function computeSkills(generated: readonly GeneratedPosting[], limit = 10): SkillCount[] {
  const counts = new Map<string, number>();
  for (const { skills } of generated) {
    for (const skill of new Set(skills)) counts.set(skill, (counts.get(skill) ?? 0) + 1);
  }
  const relevant = generated.length;
  return [...counts.entries()]
    .map(([skill, count]) => ({ skill, count, share: relevant === 0 ? 0 : count / relevant }))
    .sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill))
    .slice(0, limit);
}

// ---------- Brief (wording templated, numbers from stats) ----------

function outlookFor(stats: Stats): { rating: OutlookRating; reason: string } {
  const relevant = stats.postings_relevant;
  const lastWeek = stats.recency.le_7d;
  if (relevant >= 50) {
    return {
      rating: "Hard to fill",
      reason: `${relevant} open postings in 30 days (${lastWeek} in the last week): many employers compete for the same people.`,
    };
  }
  if (relevant >= 25) {
    return {
      rating: "Competitive",
      reason: `${relevant} postings in 30 days: steady demand, so expect to compete on pay and speed.`,
    };
  }
  return {
    rating: "Favourable",
    reason: `Only ${relevant} postings in 30 days: few employers are competing for this talent.`,
  };
}

/** The most common title among the postings: a good default for the job ad. */
function mostCommonTitle(generated: readonly GeneratedPosting[], fallback: string): string {
  const counts = new Map<string, number>();
  for (const { posting } of generated) counts.set(posting.title, (counts.get(posting.title) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] ?? fallback;
}

export function buildBrief(
  context: MarketContext,
  generated: readonly GeneratedPosting[],
  stats: Stats,
  skills: readonly SkillCount[],
  runNotes: BriefRunNotes,
): MarketBrief {
  const money = (value: number): string => formatMoney(value, stats.pay.currency);
  const { pay } = stats;
  const employers = stats.top_employers.slice(0, 3);
  const topSkills = skills.slice(0, 3);
  const payRange =
    pay.p25 !== null && pay.p75 !== null ? `${money(pay.p25)}–${money(pay.p75)}` : null;

  const insights: MarketBrief["insights"] = [
    {
      finding: `${plural(stats.postings_relevant, "relevant posting")} in the last 30 days; ${stats.recency.le_7d} were posted in the past week.`,
      confidence: stats.confidence.demand,
      postings_behind: stats.postings_relevant,
    },
    {
      finding: `${employers.map((employer) => `${employer.name} (${employer.count})`).join(", ")} posted the most roles.`,
      confidence: confidenceFor(employers.reduce((sum, employer) => sum + employer.count, 0)),
      postings_behind: employers.reduce((sum, employer) => sum + employer.count, 0),
    },
    pay.median !== null && payRange !== null
      ? {
          finding: `Disclosed pay centres on ${money(pay.median)} a year, with the middle half between ${payRange}.`,
          confidence: stats.confidence.pay,
          postings_behind: pay.disclosed_count,
        }
      : {
          finding: `Only ${plural(pay.disclosed_count, "posting")} state a salary: too few for a pay range.`,
          confidence: "Low",
          postings_behind: pay.disclosed_count,
        },
    {
      finding: `${formatPercent(pay.disclosure_share)} of postings state a salary; the rest are unlisted or Adzuna estimates.`,
      confidence: stats.confidence.demand,
      postings_behind: stats.postings_relevant,
    },
    {
      finding: `${topSkills[0].skill} appears in ${topSkills[0].count} postings (${formatPercent(topSkills[0].share)}), followed by ${topSkills[1].skill} (${topSkills[1].count}) and ${topSkills[2].skill} (${topSkills[2].count}).`,
      confidence: stats.confidence.skills,
      postings_behind: topSkills[0].count,
    },
  ];

  const payClause =
    pay.median !== null
      ? `Where pay is disclosed (${plural(pay.disclosed_count, "posting")}), the median is ${money(pay.median)} a year.`
      : "Too few postings disclose pay to give a reliable range.";

  return {
    role: context.role,
    location: context.location,
    summary: `${context.role} hiring in ${context.location} is active, with ${stats.postings_relevant} relevant postings in the last 30 days and ${stats.recency.le_7d} in the past week. ${payClause} Employers most often ask for ${topSkills[0].skill}, ${topSkills[1].skill} and ${topSkills[2].skill}.`,
    insights,
    recommendations: {
      job_title: mostCommonTitle(generated, context.role),
      salary_band: payRange ? `${payRange} a year (P25–P75 of disclosed pay)` : "Not enough disclosed pay to suggest a band",
      lead_skills: skills.slice(0, 4).map((item) => item.skill),
    },
    hiring_outlook: outlookFor(stats),
    run_notes: runNotes,
  };
}
