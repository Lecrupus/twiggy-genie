import { normaliseAllergens } from "../domain/guardrails";

/**
 * People rarely say "allergic". They say what happens: "peanuts put me in hospital", "milk gives me cramps", "doodh se pet kharab hota hai".
 * Three ways to notice it, each wider than a list of whole sentences: known phrases, a symptom next to the food, and a food that does something to somebody.
 */
const UNLABELLED = new Set("sesame mustard fish mushroom mushrooms coconut corn lupin celery".split(" "));
export const isAllergen = (t: string) => UNLABELLED.has(t) || normaliseAllergens([t]).some((a) => a === "peanut" || a !== t.replace(/s$/, "")) || ["dairy", "gluten", "soy", "egg", "eggs", "shellfish"].includes(t);

const PHRASES = /\b(hospital|ambulance|er visit|epi-?pens?|anaphyla\w*|reactions?|react(?:s|ed)? (?:badly )?to|rash(?:es)?|hives|swell\w*|itch\w*|vomit\w*|puke|throw up|(?:make|makes|made) (?:me|him|her|us|them|my \w+) (?:really |very |so |terribly )?(?:sick|ill|unwell|sneeze|itch)|(?:gets?|got|feels?|falls?) (?:really |very |so |terribly |badly )?(?:sick|ill|unwell) (?:from|with|after|if|when)|kills? (?:me|him|her)|die if|(?:doesn'?t|don'?t|does not|do not|never) (?:agree with|sit well|go well)|upsets? (?:my|his|her)|bad for (?:me|him|her|my)|(?<!no )(?:trouble|problems?|issues?) with|stay(?:ing)? (?:off|away from)|keep(?:ing)? (?:off|away from)|steer clear of|lay off|cut(?:ting)? out|given up|giving up|(?:pay|pays|paid|paying|suffer|suffers|suffered) (?:for it|dearly|all (?:day|night))|not (?:allowed|supposed)|banned|(?:must|should) ?n[o']t|won'?t eat|can'?t digest|se (?:problem|dikkat|pareshani|bimar)|suit nahi)\b/;

/** A part of someone's body, a symptom, or a place nobody wants to end up in. */
const SYMPTOMS = new RegExp([
  "(?:\\b(?:my|his|her|their|our|the)|'s) (?:\\p{L}+ )?(?:throat|tongue|lips?|mouth|face|skin|stomach|tummy|belly|guts?|bowels?|airways?|lungs?|chest)\\b",
  "\\b(?:migraines?|headaches?|nause\\w*|queasy|cramp\\w*|bloat\\w*|gassy|diarrh?o?ea|the runs|loo|toilet|bathroom|puff(?:s|ed|ing)? up|puffy|blows? up|blew up|swollen|chok(?:e|es|ed|ing)|gag|wheez\\w*|asthma|inhaler|faint(?:s|ed|ing)?|dizzy|doubled? over|(?:break|breaks|breaking|broke) out|blotch\\w*|welts|pass(?:es|ed)? out|poison\\w*|deadly (?:for|to)|fatal|lethal|life[- ]threatening|a&e|a and e|emergency|icu|clinic|(?:turn|turns|turned|go|goes|went) (?:red|blue|numb)|(?:can'?t|cannot|couldn'?t|stop|stops|stopped|struggle to|hard to|trouble) breath\\w*|(?:don'?t|doesn'?t|do not|never|didn'?t) get (?:along|on))\\b",
  "\\b(?:saans|sujan|sooj\\w*|khujli|ulti|ultiyan|chakkar|tabiyat|bimar|pet (?:mein |me )?(?:kharab|dard|phool\\w*)|gala (?:band|kharab|sooj\\w*))\\b",
].join("|"), "u");
/** "Something warm for my throat", "my tummy is rumbling": the body is the reason to eat, not the damage. */
const REMEDY = /\b(?:needs?|wants?|fill\w*|warm\w*|sooth\w*|settle[sd]?|calm\w*|comfort\w*|rumbl\w*|growl\w*|empty|hungry|craving|for (?:my|his|her|a|an|the) (?:\w+ )?(?:throat|stomach|tummy|belly|headache|cold))\b/;

const ADVERBS = new Set("always really just usually sometimes often also can will would could nearly almost once literally absolutely totally completely definitely still".split(" "));
const DAMAGES = /^(?:wreck|ruin|destroy|trigger|hurt|kill|attack|hate|upset|irritate|inflame|punish|bother|mess|poison|cause|harm|affect|floor)(?:e?s|e?d)?$/;
const DOES = new Set("makes made gives gave leaves left sends sent turns turned puts does did sets knocks".split(" ")), DO = new Set("make give leave send turn put do set knock".split(" "));
const SOMEBODY = new Set("me him her us them my his their our people someone everyone".split(" "));
/** "Paneer makes my day", "eggs give me energy", "eggs give me two": nothing wrong there. */
const PLEASANT = /\b(?:happ\w+|smil\w+|energy|strength|strong|protein|full|hungry|drool\w*|joy|comfort|good|great|better|best|alive|home|nostalgi\w*|day|satisfied|mood|life|peace|warm|co[sz]y|one|two|three|four|some|extra|more|plates?|\d+)\b/;

/** "Soy triggers my migraines", "wheat leaves me doubled over": the foods in a clause that do something bad to somebody. */
function culprits(tokens: string[]): string[] {
  return tokens.filter((food, i) => {
    if (!isAllergen(food)) return false;
    let j = i + 1;
    while (ADVERBS.has(tokens[j] ?? "")) j++;
    const verb = tokens[j] ?? "", helped = j > i + 1, whom = /^(?:up|with|off|out)$/.test(tokens[j + 1] ?? "") ? j + 2 : j + 1;
    if (DAMAGES.test(verb)) return /^(?:cause|trigger)/.test(verb) || SOMEBODY.has(tokens[whom] ?? "");
    // "Eggs give me cramps" is about eggs. "Egg biryani give me two" is an order.
    return (DOES.has(verb) || (DO.has(verb) && (helped || food.endsWith("s")))) && SOMEBODY.has(tokens[whom] ?? "") && !PLEASANT.test(tokens.slice(whom).join(" "));
  });
}

/** "Peanuts? They put me in hospital" and "Milk. I can't breathe": the food is in the sentence before. */
const REFERS_BACK = /^\s*(?:(?:and|because|since|even|just) )*(?:they|it|that|those|these|this|which|one|woh|isse|usse|inse|i (?:can'?t|cannot|stop|start|end|get|go|break|turn|choke|faint|pass))\b/;

/** The foods that harm this person, or somebody they are ordering for, in their own words. */
export function readHarms(text: string): string[] {
  const clauses = text.replace(/’/g, "'").split(/[.;!?,]|\bbut\b|\bso\b/).map((clause) => {
    const tokens = clause.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
    return { clause, tokens, foods: tokens.filter(isAllergen) };
  });
  return clauses.flatMap(({ clause, tokens, foods }, i) => {
    const symptom = SYMPTOMS.test(clause) && !REMEDY.test(clause);
    if (foods.length) return PHRASES.test(clause) || symptom ? foods : culprits(tokens);
    return PHRASES.test(clause) || (symptom && REFERS_BACK.test(clause)) ? clauses[i - 1]?.foods ?? [] : [];
  });
}
