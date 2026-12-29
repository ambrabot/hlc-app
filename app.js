// HLC Club — app logic. Talks to the Worker API for real auth, favorites sync, and Stripe checkout.
(() => {
  const API = /localhost|127\.0\.0\.1/.test(location.hostname)
    ? 'http://localhost:8787'
    : 'https://hlcapp-api.ambrainvestimentos.workers.dev';
  const CLUB = 'hlc-club';
  const STRIPE_PK = 'pk_live_51PCN4JDaaq6By5Hj8QD9gEGEvIFvHYeaUI1HDTCFESjx5kyg5l7wGJmv2g8GsDOoghyesiYUfWXFlYslRWBeXupr00zWQwdePI'; // public, shared US acct
  const ADMINS = new Set(['julsgarcia@gmail.com', 'juliagarciaus@gmail.com', 'ambrainvestimentos@gmail.com', 'info@healthyfoodrecipesclub.com']);
  const isAdmin = () => ADMINS.has((state.user?.email || '').toLowerCase());

  // --- Shop the ingredients (affiliate commerce) ---
  const HLC_AMAZON_TAG = 'healthyfo01ba-20';
  const HLC_INSTACART_URL = 'https://www.instacart.com/store/s?k='; // TODO: replace with real Instacart partner/affiliate deep link
  function fireEvent(kind, detail) {
    try {
      fetch(API + '/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(detail == null ? { kind } : { kind, detail }) }).catch(() => {});
    } catch (e) {}
  }
  // Turn a recipe ingredient line into buyable search terms (split multi-item lines, strip quantities/prep notes).
  function shopTerm(part) {
    let s = String(part).trim();
    s = s.replace(/\([^)]*\)/g, ' ');                                  // (crust), (70%+), (vegan)
    s = s.replace(/,[^,]*$/, '');                                       // trailing ", soaked" / ", to roll"
    s = s.replace(/\s+(to (top|roll|serve|dip|drizzle|garnish)|as needed)\b.*$/i, '');
    s = s.replace(/^[\s\d½¼¾⅓⅔⅛⅜⅝⅞~+.-]+/, '');                         // leading quantities
    s = s.replace(/^(cups?|tbsp|tbs|tsp|g|kg|oz|ml|l|shot|shots|cloves?|pinch|jar|handful|of)\b\.?\s*/i, '');
    s = s.replace(/^of\s+/i, '');
    return s.replace(/\s+/g, ' ').trim();
  }
  function shopItems(r) {
    const out = [];
    (r && r.ingredients || []).forEach((line) => {
      String(line).split('·').forEach((part) => {
        const label = part.trim(); const term = shopTerm(part);
        if (term) out.push({ label, term });
      });
    });
    return out;
  }
  function shopBlock(r) {
    const items = shopItems(r);
    if (!items.length) return '';
    const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>';
    const rows = items.map((it) => {
      const url = 'https://www.amazon.com/s?k=' + encodeURIComponent(it.term) + '&tag=' + encodeURIComponent(HLC_AMAZON_TAG);
      return `<li><span class="shopIng">${esc(it.label)}</span><a class="shopBuy" href="${url}" target="_blank" rel="noopener nofollow sponsored" data-shop="${esc(r.id)}"><span>Amazon</span>${arrow}</a></li>`;
    }).join('');
    const deliverUrl = HLC_INSTACART_URL + encodeURIComponent(items.map((it) => it.term).join(' '));
    const cart = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h2l2 12h9l2-8H7"/><circle cx="9.5" cy="19.5" r="1.3"/><circle cx="16.5" cy="19.5" r="1.3"/></svg>';
    return `
      <div class="shopHead"><h3>Shop these ingredients</h3><span class="shopDisc">Affiliate links — HLC may earn a small commission, at no cost to you.</span></div>
      <ul class="shopList">${rows}</ul>
      <a class="btn shopDeliver" href="${deliverUrl}" target="_blank" rel="noopener nofollow sponsored" data-shop="${esc(r.id)}">${cart}<span>Get it delivered · Instacart</span></a>`;
  }

  const RECIPES = window.HLC_RECIPES || [];
  // Localize a recipe for display: merge its per-language i18n over the English base
  // (translations only override text fields; id/image/level/macros/goals/daypart stay).
  function curLang() { try { return localStorage.getItem('hlc:lang') || 'en'; } catch { return 'en'; } }
  // Weight unit — device-local profile field (see store.profile below). Default follows the
  // chosen/detected language (US English -> lb, everywhere else -> kg) until the person picks
  // explicitly. This is a real unit, not a cosmetic label: it gates the protein-target math.
  const LB_PER_KG = 2.20462;
  function defaultUnit() { try { return curLang() === 'en' ? 'lb' : 'kg'; } catch { return 'lb'; } }
  function convertWeight(v, from, to) { if (v == null || from === to) return v; return from === 'lb' ? v / LB_PER_KG : v * LB_PER_KG; }
  function round1(n) { return Math.round(n * 10) / 10; }
  // Recipe translations live in a separate file (recipes-i18n.js) loaded lazily only when a
  // non-English language is active — keeps the default (English) payload ~5x smaller.
  let __i18nLoading = null;
  function loadRecipeI18n() {
    if (window.HLC_I18N) return Promise.resolve();
    if (__i18nLoading) return __i18nLoading;
    __i18nLoading = new Promise((res) => {
      const s = document.createElement('script'); s.src = '/recipes-i18n.js?v=20261229-103';
      s.onload = () => res(); s.onerror = () => res();
      document.head.appendChild(s);
    });
    return __i18nLoading;
  }
  function L(r) {
    const lang = curLang();
    if (lang === 'en' || !r || !window.HLC_I18N) return r;
    const tr = window.HLC_I18N[r.id] && window.HLC_I18N[r.id][lang];
    return tr ? Object.assign({}, r, tr) : r;
  }
  const TEAS = [
    { title: 'Peppermint Ginger Reset', tcm: 'Warming', for: ['Bloating', 'After dinner'], ingredients: 'Fresh ginger, peppermint, lemon peel, hot water', steep: '5–7 min', why: 'Ginger and peppermint are traditionally used to ease digestive comfort; the warm ritual helps close the kitchen after dinner.' },
    { title: 'Cinnamon Cacao Calm', tcm: 'Warming', for: ['Sweet cravings', 'Evening'], ingredients: 'Cacao, cinnamon, almond milk, pinch of salt', steep: 'Warm 4 min', why: 'A sweet cup that satisfies the craving ritual — cacao polyphenols and cinnamon, no sugar spiral.' },
    { title: 'Lemon Mineral Morning', tcm: 'Neutral', for: ['Hydration', 'Before coffee'], ingredients: 'Warm water, lemon, tiny pinch sea salt', steep: 'Ready', why: 'A gentle morning cue that hydrates before caffeine and gives a soft mineral start to the day.' },
    { title: 'Fennel After-Meal', tcm: 'Warming', for: ['Bloating', 'Heaviness'], ingredients: 'Fennel seeds, hot water', steep: '8–10 min', why: 'Fennel is a classic post-meal carminative in traditional use — soothing when meals feel heavy.' },
    { title: 'Chamomile Wind-Down', tcm: 'Cooling', for: ['Sleep', 'Stress'], ingredients: 'Chamomile flowers, hot water, optional honey', steep: '5 min', why: 'A calming evening ritual traditionally used to settle the mind and ease into rest.' },
    { title: 'Turmeric Ginger Glow', tcm: 'Warming', for: ['Anti-inflammatory', 'Immunity'], ingredients: 'Turmeric, ginger, black pepper, coconut milk', steep: 'Warm 5 min', why: 'Turmeric with a pinch of black pepper and warming ginger — a comforting anti-inflammatory cup.' }
  ];
  const GOALS = ['All', 'Energy', 'Protein', 'Gut health', 'Anti-inflammatory', 'Sleep', 'Focus', 'Satiety', 'Sweet cravings'];
  const DAYPARTS = ['All', 'Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink', 'Dessert'];
  // Onboarding wellness assessment — baseline check-in (not a diagnosis).
  const ASSESS_Q = [
    { key: 'energy', label: 'Energy through the day', lo: 'Often drained', hi: 'Energized' },
    { key: 'sleep', label: 'Sleep quality', lo: 'Restless', hi: 'Deep & restful' },
    { key: 'focus', label: 'Focus & clarity', sub: 'The opposite of brain fog', lo: 'Foggy', hi: 'Sharp' },
    { key: 'digestion', label: 'Digestion & comfort', lo: 'Uneasy', hi: 'Comfortable' },
    { key: 'inflammation', label: 'Aches, stiffness or puffiness', sub: 'Joints, hands, face — your inflammation baseline', lo: 'Often', hi: 'Rarely' }
  ];
  const WGOALS = ['More energy', 'Less bloating', 'Less inflammation', 'Better sleep', 'Sweet cravings', 'Clearer mind', 'Athletic performance'];
  const WGOAL_MAP = { 'More energy': ['Energy', 'Protein'], 'Less bloating': ['Gut health'], 'Less inflammation': ['Anti-inflammatory'], 'Better sleep': ['Sleep', 'Anti-inflammatory'], 'Sweet cravings': ['Sweet cravings'], 'Clearer mind': ['Focus', 'Protein'], 'Athletic performance': ['Protein', 'Energy'] };
  function tunedGoals() { return [...new Set((state.assessment?.goals || []).flatMap((g) => WGOAL_MAP[g] || []))]; }
  function isAthleticGoal() { return (state.assessment?.goals || []).includes('Athletic performance'); }
  // Eixo B catalog — open-vocabulary by design (see ADR): a small honest seed + a free-text
  // "other" escape, never a fixed 3-item enum. Grows by adding an entry here, no migration.
  // RULE (decision_hlc_protein_claim_review L5c) — condition may change TONE and ORDER,
  // NEVER the SET of recipes shown. And this catalog is itself gated: self-description terms
  // (anxiety, burnout, low mood, sleep trouble) are fine to add. DIAGNOSIS-shaped terms
  // (PCOS, Hashimoto's, diabetes, endometriosis...) are NOT — diagnosis + food recommendation
  // becomes medical nutrition therapy fast. Any new entry needs review before it exists here.
  const CONDITIONS = [
    { id: 'anxiety', key: 'cond_anxiety', label: 'Anxiety' },
    { id: 'burnout', key: 'cond_burnout', label: 'Burnout' },
    { id: 'sleep_trouble', key: 'cond_sleep_trouble', label: 'Sleep trouble' },
    { id: 'low_mood', key: 'cond_low_mood', label: 'Low mood' }
  ];
  function calmMode() { return (store.conditions.items || []).length > 0; }
  // Fullscript — optional practitioner-grade supplement layer (Julia's dispensary → commission).
  // Descriptive/traditional-use only; no doses, no prescription. Guardrail: "optional · consult your provider".
  const FULLSCRIPT_URL = 'https://us.fullscript.com/welcome/healthyfoodrecipesclub';
  // Partner links — HLC earns a commission on each; product-only, never a business/recruit pitch.
  const SHAKLEE_OFFERS_URL = 'https://us.shaklee.com/en_US/hlc/current-offers';
  const AMAZON_URL = 'https://www.amazon.com/?tag=' + encodeURIComponent(HLC_AMAZON_TAG);
  const SUPPLEMENTS = [
    { name: 'Probiotic blend', note: 'Supports gut flora' },
    { name: 'L-Glutamine', note: 'Gut-lining support' },
    { name: 'Digestive enzymes', note: 'With meals' },
    { name: 'Magnesium', note: 'Calm & regularity' },
    { name: 'Omega-3', note: 'Anti-inflammatory support' }
  ];
  // 7-Day Gut Reset — each day maps to real recipe atoms (day 1 is the free preview).
  const PROTOCOL = [
    { focus: 'Reset & hydrate', title: 'Gentle start', habit: 'Warm water + lemon on waking; eat slowly, chew well.', recipes: ['brigadeiro', 'churros-chia'], tea: 'Peppermint Ginger Reset, after dinner.' },
    { focus: 'Fiber foundation', title: 'Feed the flora', habit: 'Add a fiber source to every plate; aim for 30g today.', recipes: ['date-caramel', 'banoffee'], tea: 'Lemon Mineral Morning, before coffee.' },
    { focus: 'Polyphenol day', title: 'Color & cacao', habit: 'Berries + dark cacao; a 10-minute walk after lunch.', recipes: ['fudge-brownie', 'chocolate-bark'], tea: 'Cinnamon Cacao Calm, mid-afternoon.' },
    { focus: 'Protein & satisfaction', title: 'Steady energy', habit: 'Anchor each meal with protein so cravings stay quiet.', recipes: ['pb-fudge', 'twix'], tea: 'Peppermint Ginger Reset, evening.' },
    { focus: 'Anti-inflammatory', title: 'Calm the system', habit: 'Omega-3s + bright fruit; no screens 1h before bed.', recipes: ['passionfruit-mousse', 'berry-cheesecake'], tea: 'Lemon Mineral Morning.' },
    { focus: 'Gut-loving fats', title: 'Nourish & soothe', habit: 'Healthy fats + fermented food; hydrate through the day.', recipes: ['coconut-kisses', 'coconut-bonbons'], tea: 'Cinnamon Cacao Calm.' },
    { focus: 'Celebrate & sustain', title: 'Make it a rhythm', habit: 'Pick your 3 favorites from the week to keep on repeat.', recipes: ['lemon-tart', 'strawberry-bonbons'], tea: 'Your favorite ritual.' }
  ];

  const store = {
    get token() { return localStorage.getItem('hlc:token') || ''; },
    set token(v) { v ? localStorage.setItem('hlc:token', v) : localStorage.removeItem('hlc:token'); },
    get localFavs() { try { return JSON.parse(localStorage.getItem('hlc:favorites')) || []; } catch { return []; } },
    set localFavs(v) { localStorage.setItem('hlc:favorites', JSON.stringify(v)); },
    get cleanHistory() { try { return JSON.parse(localStorage.getItem('hlc:cleanhist')) || []; } catch { return []; } },
    set cleanHistory(v) { localStorage.setItem('hlc:cleanhist', JSON.stringify((v || []).slice(0, 12))); },
    get week() { try { return JSON.parse(localStorage.getItem('hlc:week')) || null; } catch { return null; } },
    set week(v) { v ? localStorage.setItem('hlc:week', JSON.stringify(v)) : localStorage.removeItem('hlc:week'); },
    get streak() { try { return JSON.parse(localStorage.getItem('hlc:streak')) || { count: 0, last: null, best: 0 }; } catch { return { count: 0, last: null, best: 0 }; } },
    set streak(v) { localStorage.setItem('hlc:streak', JSON.stringify(v)); },
    get log() { try { return JSON.parse(localStorage.getItem('hlc:log')) || {}; } catch { return {}; } },
    set log(v) { localStorage.setItem('hlc:log', JSON.stringify(v)); },
    // Eixo C (unit + future D1-synced fields) — device-local for now, Phase 1.
    get profile() { try { return Object.assign({ unit: defaultUnit() }, JSON.parse(localStorage.getItem('hlc:profile')) || {}); } catch { return { unit: defaultUnit() }; } },
    set profile(v) { localStorage.setItem('hlc:profile', JSON.stringify(v)); },
    // Eixo A (cycle) — device-only, by design. NEVER read this into any api()/coachContext() payload.
    get cycle() { try { return JSON.parse(localStorage.getItem('hlc:cycle')) || { enabled: false }; } catch { return { enabled: false }; } },
    set cycle(v) { localStorage.setItem('hlc:cycle', JSON.stringify(v)); },
    // Eixo B (conditions) — device-only, by design. NEVER read this into any api()/coachContext() payload.
    get conditions() { try { return JSON.parse(localStorage.getItem('hlc:conditions')) || { items: [] }; } catch { return { items: [] }; } },
    set conditions(v) { localStorage.setItem('hlc:conditions', JSON.stringify(v)); },
    // Brain (decision_hlc_brain_behavioral_system.md §1) — today only the Personal Success
    // Model's weekly-recompute cache lives here ({best:{...}|null, computedAt:'YYYY-MM-DD'});
    // a future BRAIN_RULES cooldown (`seen`) is additive to this same object. Device-local by
    // design (ADR §4.4) — never synced, never sent to api()/coachContext().
    get brain() { try { return JSON.parse(localStorage.getItem('hlc:brain')) || {}; } catch { return {}; } },
    set brain(v) { localStorage.setItem('hlc:brain', JSON.stringify(v)); }
  };

  const state = {
    view: 'today',
    query: '',
    goal: 'All',
    daypart: 'All',
    week: store.week,
    weekDay: null,
    log: store.log,
    oura: null,
    user: null,
    favorites: new Set(store.localFavs),
    entitlements: new Set(),
    selected: null,
    authIntent: null,
    assessment: null,
    pendingCheckout: null,
    pendingPay: null,
    coach: { messages: [], busy: false }
  };

  // ---- Quality lens engine (calories quality, not just quantity) ----
  // Anchored in NOVA processing + Nutri-Score + anti-inflammatory ingredients (DII concept).
  // Educational guide, never a medical/clinical measure.
  const ANTI_INFLAM = ['cacao', 'cocoa', 'berr', 'raspberr', 'blueberr', 'strawberr', 'almond', 'walnut', 'hazelnut', 'cashew', 'chia', 'flax', 'coconut', 'olive', 'avocado', 'ginger', 'turmeric', 'cinnamon', 'oat', 'date', 'lemon', 'pecan', 'pumpkin seed'];
  const INFLAM = ['glucose syrup', 'corn syrup', 'high fructose', 'syrup', 'maltodextrin', 'dextrose', 'palm oil', 'sunflower oil', 'soybean oil', 'canola', 'hydrogenated', 'refined', 'lecithin', 'emulsifier', 'flavour', 'flavor', 'colour', 'color', 'preservative', 'aspartame', 'sucralose'];
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const band = (s) => s >= 80 ? { label: 'Nourishing', color: '#6ee7b7' } : s >= 55 ? { label: 'Moderate', color: '#e0b04a' } : { label: 'Inflammatory', color: '#e08a6a' };

  // Score a packaged product from Open Food Facts data.
  // Curated harmful-additive reference: e-number -> [name, why it harms the body, banned/restricted where].
  const ADDITIVE_INFO = {
    e102: ['Tartrazine (Yellow 5)', 'Azo dye linked to hyperactivity in sensitive children and allergic reactions.', 'Warning label required in the EU; banned in Norway.'],
    e104: ['Quinoline Yellow', 'Synthetic dye linked to hyperactivity.', 'Banned in the US, Australia & Norway.'],
    e110: ['Sunset Yellow (Yellow 6)', 'Azo dye associated with hyperactivity and allergic responses.', 'EU warning label required; restricted in Norway.'],
    e122: ['Carmoisine (Azorubine)', 'Azo dye linked to hyperactivity.', 'Banned in the US, Japan & Norway.'],
    e124: ['Ponceau 4R', 'Azo dye associated with hyperactivity.', 'Banned in the US & Norway.'],
    e127: ['Erythrosine (Red 3)', 'Synthetic dye with thyroid-tumour concerns in animal studies.', 'Banned by the US FDA in food (2025).'],
    e129: ['Allura Red (Red 40)', 'Synthetic red dye linked to hyperactivity and attention problems in children; some people with autoimmune conditions also react to synthetic dyes.', 'EU warning label; banned in California school food.'],
    e131: ['Patent Blue', 'Synthetic dye that can cause allergic reactions.', 'Banned in the US, Australia & Norway.'],
    e133: ['Brilliant Blue', 'Synthetic dye; allergic reactions in sensitive people.', ''],
    e142: ['Green S', 'Synthetic dye.', 'Banned in the US, Canada & Japan.'],
    e150d: ['Caramel colour IV', 'May contain 4-MEI, flagged as a possible carcinogen.', ''],
    e171: ['Titanium dioxide', 'Whitener with genotoxicity (DNA-damage) concerns.', 'Banned in the European Union (2022).'],
    e211: ['Sodium benzoate', 'Can form benzene with vitamin C; linked to hyperactivity.', ''],
    e220: ['Sulphur dioxide', 'Sulphite preservative that can trigger asthma and allergic reactions.', ''],
    e249: ['Potassium nitrite', 'Forms nitrosamines; processed meats raise colorectal-cancer risk.', 'Tightly restricted in the EU.'],
    e250: ['Sodium nitrite', 'Forms nitrosamines; processed meats raise colorectal-cancer risk.', 'Tightly restricted in the EU.'],
    e251: ['Sodium nitrate', 'Linked, via nitrosamines, to processed-meat cancer risk.', 'Tightly restricted in the EU.'],
    e320: ['BHA', 'Preservative classed “possibly carcinogenic” (IARC 2B); endocrine concerns.', 'Restricted in the EU & Japan.'],
    e321: ['BHT', 'Synthetic preservative with possible endocrine and liver effects.', 'Restricted in parts of the EU.'],
    e338: ['Phosphoric acid', 'Common in colas; high intake linked to lower bone density.', ''],
    e407: ['Carrageenan', 'Thickener that may promote gut inflammation in susceptible people.', ''],
    e433: ['Polysorbate 80', 'Emulsifier shown to disrupt the gut microbiome and barrier in studies.', ''],
    e466: ['Carboxymethylcellulose', 'Emulsifier linked to gut-microbiome disruption and inflammation.', ''],
    e621: ['MSG (glutamate)', 'Flavour enhancer that triggers headaches/sensitivity in some people.', ''],
    e924: ['Potassium bromate', 'Flour improver classed as a possible human carcinogen.', 'Banned in the EU, UK, Canada & Brazil.'],
    e927a: ['Azodicarbonamide', 'Dough conditioner that degrades into a suspected carcinogen.', 'Banned in the EU & Australia.'],
    e950: ['Acesulfame K', 'Artificial sweetener with emerging gut-microbiome and glucose concerns.', ''],
    e951: ['Aspartame', 'Sweetener classed “possibly carcinogenic” (IARC 2B, 2023); headaches in some.', ''],
    e952: ['Cyclamate', 'Artificial sweetener.', 'Banned in the United States.'],
    e954: ['Saccharin', 'Artificial sweetener; may alter gut bacteria and glucose response.', ''],
    e955: ['Sucralose', 'Linked to altered gut bacteria; may form harmful compounds when heated.', '']
  };
  // Harmful ingredients spotted by name in the ingredient list: [keywords, name, why, banned-where].
  const HARMFUL_KEYWORDS = [
    [['high fructose corn syrup', 'high-fructose', 'glucose-fructose', 'corn syrup'], 'High-fructose corn syrup', 'Cheap liquid sugar tied to insulin resistance, fatty liver and weight gain.', ''],
    [['partially hydrogenated', 'hydrogenated'], 'Hydrogenated oils (trans fat)', 'Trans fats raise LDL, lower HDL and drive inflammation and heart disease.', 'Trans fats banned/limited in the US, EU & Canada.'],
    [['potassium bromate'], 'Potassium bromate', 'Flour improver classed as a possible human carcinogen.', 'Banned in the EU, UK, Canada & Brazil.'],
    [['brominated vegetable oil', 'brominated'], 'Brominated vegetable oil (BVO)', 'Bromine can accumulate in body tissue.', 'Banned in the EU & Japan; revoked in the US (2024).'],
    [['azodicarbonamide'], 'Azodicarbonamide', 'Dough conditioner that degrades into a suspected carcinogen.', 'Banned in the EU & Australia.'],
    [['palm oil'], 'Palm oil', 'Very high in saturated fat; heavy intake can raise cholesterol.', ''],
    [['maltodextrin'], 'Maltodextrin', 'High-glycemic filler that spikes blood sugar and may disturb gut bacteria.', ''],
    [['artificial flavor', 'artificial flavour', 'artificial flavoring'], 'Artificial flavouring', 'Undisclosed synthetic flavour compounds — no nutritional value.', ''],
    [['modified starch', 'modified corn starch'], 'Modified starch', 'Ultra-processed thickener; a marker of highly processed food.', ''],
    [['soybean oil', 'canola oil', 'sunflower oil', 'vegetable oil', 'vegetable fat', 'rapeseed'], 'Refined vegetable & seed oils', 'High in omega-6 and often heat/chemically refined; in excess can tip the body toward inflammation.', ''],
    [['invert sugar', 'dextrose', 'glucose syrup'], 'Added refined sugars', 'Fast-absorbing sugars that spike blood glucose and feed cravings.', '']
  ];
  // Additive class from its E-number, so we can label "Colour", "Flavour enhancer", "Sweetener"…
  function additiveCategory(e) {
    const n = parseInt(String(e).replace(/[^0-9]/g, ''), 10);
    if (!n) return 'Additive';
    if (n < 200) return 'Colour';
    if (n < 300) return 'Preservative';
    if (n < 400) return 'Antioxidant';
    if (n < 500) return 'Thickener / Emulsifier';
    if (n < 600) return 'Acidity / Anti-caking';
    if (n < 700) return 'Flavour enhancer';
    if (n >= 920 && n < 930) return 'Flour treatment';
    if (n >= 950 && n < 970) return 'Sweetener';
    return 'Additive';
  }
  function harmfulItems(p) {
    const out = []; const seen = new Set();
    const push = (name, why, banned, sev, cat) => { const k = name.toLowerCase(); if (seen.has(k)) return; seen.add(k); out.push({ name, why, banned: banned || '', sev, cat: cat || '' }); };
    for (const tag of (p.additives_tags || [])) {
      const e = String(tag).replace(/^[a-z]+:/, '').replace(/[^a-z0-9]/g, '');
      const info = ADDITIVE_INFO[e];
      if (info) push(info[0], info[1], info[2], 'bad', additiveCategory(e));
    }
    const ing = (p.ingredients_text || '').toLowerCase();
    for (const [keys, name, why, banned] of HARMFUL_KEYWORDS) {
      if (!keys.some((k) => ing.includes(k))) continue;
      const l = name.toLowerCase();
      const cat = /sugar|syrup|dextrose/.test(l) ? 'Added sugar' : /oil|palm|fat/.test(l) ? 'Fat' : /flavour|flavor/.test(l) ? 'Flavouring' : '';
      push(name, why, banned, 'warn', cat);
    }
    // Acrylamide forms in high-heat starchy foods — flagged by category (OFF has no direct field).
    const cats = (p.categories_tags || []).join(' ');
    if (/chips|crisps|french-fries|fries|fried|crackers|biscuit|cookie|breakfast-cereal|roasted|coffee|toast|rusk/.test(cats)) {
      push('Acrylamide risk', 'High-heat starchy foods (fried, baked, roasted) can form acrylamide, a probable human carcinogen.', 'EU enforces acrylamide benchmark levels.', 'warn', 'Process contaminant');
    }
    return out;
  }
  // Diet labels (gluten/lactose/dairy-free…) + declared allergens & traces.
  function dietaryInfo(p) {
    const strip = (arr) => (arr || []).map((t) => String(t).replace(/^[a-z]+:/, ''));
    const labels = strip(p.labels_tags); const ana = strip(p.ingredients_analysis_tags);
    const has = (set, ...keys) => keys.some((k) => set.includes(k));
    const good = [];
    if (has(labels, 'gluten-free', 'no-gluten') || has(ana, 'no-gluten')) good.push('diet_gluten');
    if (has(labels, 'no-lactose', 'lactose-free')) good.push('diet_lactose');
    if (has(labels, 'dairy-free', 'no-milk')) good.push('diet_dairy');
    if (has(labels, 'vegan') || has(ana, 'vegan')) good.push('diet_vegan');
    if (has(labels, 'no-added-sugar', 'no-sugar', 'without-added-sugar')) good.push('diet_nosugar');
    if (has(labels, 'organic', 'eu-organic')) good.push('diet_organic');
    if (has(labels, 'kosher')) good.push('diet_kosher');
    if (has(labels, 'halal')) good.push('diet_halal');
    if (has(ana, 'palm-oil-free')) good.push('diet_palmfree');
    const clean = (arr) => [...new Set(strip(arr).map((t) => t.replace(/-/g, ' ')))].filter(Boolean);
    return { good: [...new Set(good)], allergens: clean(p.allergens_tags), traces: clean(p.traces_tags) };
  }

  // Beneficial ingredients spotted by name → why they're good for the body.
  const BENEFITS = [
    [['oat', 'aveia', 'avena'], 'Oats', 'Beta-glucan fibre that lowers cholesterol and steadies blood sugar.'],
    [['almond', 'amêndoa', 'walnut', 'nut', 'noz', 'cashew', 'pistachio'], 'Nuts', 'Healthy fats, vitamin E and magnesium for heart, brain and skin.'],
    [['olive oil', 'azeite'], 'Olive oil', 'Polyphenols + monounsaturated fat — anti-inflammatory and heart-protective.'],
    [['turmeric', 'curcuma', 'cúrcuma'], 'Turmeric', 'Curcumin, one of the strongest natural anti-inflammatory compounds.'],
    [['ginger', 'gengibre'], 'Ginger', 'Gingerol — calms inflammation and soothes digestion.'],
    [['cinnamon', 'canela'], 'Cinnamon', 'May help steady blood sugar and add sweetness without sugar.'],
    [['cocoa', 'cacao', 'cacau', 'dark chocolate'], 'Cacao', 'Flavanol antioxidants that support blood flow and mood.'],
    [['blueberr', 'strawberr', 'raspberr', 'berry', 'berries', 'morango', 'frutas vermelhas', 'açaí', 'acai'], 'Berries', 'Anthocyanin antioxidants that fight inflammation and protect cells.'],
    [['green tea', 'matcha', 'chá verde'], 'Green tea', 'EGCG antioxidants that support metabolism and calm.'],
    [['chia', 'flax', 'linhaça', 'linseed'], 'Chia / flax', 'Omega-3 ALA plus fibre for the gut and heart.'],
    [['spinach', 'kale', 'espinafre', 'couve', 'greens'], 'Leafy greens', 'Folate, vitamin K and antioxidants with very few calories.'],
    [['avocado', 'abacate'], 'Avocado', 'Monounsaturated fat, potassium and fibre that keep you full.'],
    [['yogurt', 'yoghurt', 'iogurte', 'kefir'], 'Yogurt / kefir', 'Live probiotics that support a healthy gut microbiome.'],
    [['garlic', 'alho'], 'Garlic', 'Allicin — supports immunity and cardiovascular health.'],
    [['salmon', 'salmão', 'sardine', 'mackerel'], 'Oily fish', 'Omega-3 EPA/DHA — anti-inflammatory, good for heart and brain.']
  ];
  function goodItems(p) {
    const out = []; const seen = new Set();
    const push = (name, why) => { const k = name.toLowerCase(); if (seen.has(k)) return; seen.add(k); out.push({ name, why }); };
    const ing = (p.ingredients_text || '').toLowerCase();
    for (const [keys, name, why] of BENEFITS) { if (keys.some((k) => ing.includes(k))) push(name, why); }
    const n = p.nutriments || {};
    if ((n.fiber_100g ?? 0) >= 5) push('High in fibre', 'Feeds your gut bacteria and steadies blood sugar.');
    if ((n.proteins_100g ?? 0) >= 10) push('High in protein', 'Keeps you full and supports muscle.');
    if (p.nova_group && p.nova_group <= 2) push('Minimally processed', 'Close to whole food — your body recognizes it.');
    return out;
  }

  // Single-ingredient / whole-food knowledge base: benefits, nutrients, antioxidants + clean recipes.
  const WHOLE_FOODS = [
    { keys: ['strawberr', 'morango', 'fresa', 'fragole'], name: 'Strawberries', vitamins: ['Vitamin C', 'Folate (B9)', 'Vitamin K'], minerals: ['Manganese', 'Potassium'], antioxidants: ['Anthocyanins', 'Ellagic acid', 'Quercetin'], benefits: ['Vitamin C and anthocyanins fight inflammation and protect skin and cells.', 'Polyphenols help steady blood sugar after meals.', 'Heart-friendly: linked to lower LDL cholesterol and blood pressure.'], recipeIds: ['strawberry-bonbons', 'berry-cheesecake'] },
    { keys: ['blueberr', 'mirtilo', 'arándano'], name: 'Blueberries', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Manganese'], antioxidants: ['Anthocyanins', 'Pterostilbene'], benefits: ['Among the highest antioxidant fruits — protective for brain and memory.', 'Support healthy blood sugar and blood vessels.'], recipeIds: ['berry-cheesecake'] },
    { keys: ['banana', 'plátano'], name: 'Banana', vitamins: ['Vitamin B6', 'Vitamin C'], minerals: ['Potassium', 'Magnesium'], antioxidants: ['Dopamine', 'Catechins'], benefits: ['Potassium supports healthy blood pressure and muscle function.', 'Resistant starch and fibre feed gut bacteria and give steady energy.'], recipeIds: [] },
    { keys: ['avocado', 'abacate', 'aguacate'], name: 'Avocado', vitamins: ['Vitamin K', 'Folate', 'Vitamin E'], minerals: ['Potassium', 'Magnesium'], antioxidants: ['Lutein', 'Zeaxanthin'], benefits: ['Monounsaturated fat supports heart health and keeps you full.', 'Helps your body absorb fat-soluble vitamins from other foods.'], recipeIds: [] },
    { keys: ['almond', 'amêndoa', 'almendra'], name: 'Almonds', vitamins: ['Vitamin E', 'Riboflavin (B2)'], minerals: ['Magnesium', 'Manganese', 'Calcium'], antioxidants: ['Vitamin E', 'Flavonoids'], benefits: ['Vitamin E and healthy fats protect heart and skin.', 'Magnesium supports blood sugar and relaxed muscles.'], recipeIds: ['pb-fudge'] },
    { keys: ['spinach', 'espinafre', 'espinaca'], name: 'Spinach', vitamins: ['Vitamin K', 'Vitamin A', 'Folate'], minerals: ['Iron', 'Magnesium'], antioxidants: ['Lutein', 'Zeaxanthin', 'Quercetin'], benefits: ['Vitamin K and nitrates support bones, blood pressure and circulation.', 'Lutein protects the eyes; very nutrient-dense for few calories.'], recipeIds: [] },
    { keys: ['oat', 'aveia', 'avena'], name: 'Oats', vitamins: ['B1 (Thiamin)', 'B5'], minerals: ['Manganese', 'Phosphorus', 'Magnesium'], antioxidants: ['Avenanthramides'], benefits: ['Beta-glucan fibre lowers cholesterol and steadies blood sugar.', 'Avenanthramides are anti-inflammatory and soothe the gut.'], recipeIds: [] },
    { keys: ['ginger', 'gengibre', 'jengibre'], name: 'Ginger', vitamins: ['Vitamin B6'], minerals: ['Magnesium', 'Potassium'], antioxidants: ['Gingerol', 'Shogaol'], benefits: ['Gingerol eases nausea, bloating and inflammation.', 'Supports digestion and circulation.'], recipeIds: [] },
    { keys: ['turmeric', 'cúrcuma', 'curcuma'], name: 'Turmeric', vitamins: ['Vitamin B6'], minerals: ['Manganese', 'Iron'], antioxidants: ['Curcumin'], benefits: ['Curcumin is a powerful anti-inflammatory and antioxidant.', 'Best absorbed with black pepper and a little fat.'], recipeIds: [] },
    { keys: ['egg', 'ovo', 'huevo'], name: 'Eggs', vitamins: ['B12', 'Vitamin D', 'Choline'], minerals: ['Selenium', 'Iodine'], antioxidants: ['Lutein', 'Zeaxanthin'], benefits: ['Complete protein with choline for brain and metabolism.', 'Lutein and zeaxanthin protect the eyes.'], recipeIds: [] },
    { keys: ['salmon', 'salmão', 'salmón'], name: 'Salmon', vitamins: ['B12', 'Vitamin D', 'B6'], minerals: ['Selenium', 'Potassium'], antioxidants: ['Astaxanthin'], benefits: ['Omega-3 EPA/DHA are anti-inflammatory and support heart and brain.', 'Astaxanthin is a potent antioxidant for skin and cells.'], recipeIds: [] },
    { keys: ['sweet potato', 'batata doce', 'batata-doce', 'boniato'], name: 'Sweet potato', vitamins: ['Vitamin A (beta-carotene)', 'Vitamin C'], minerals: ['Potassium', 'Manganese'], antioxidants: ['Beta-carotene', 'Anthocyanins'], benefits: ['Beta-carotene supports immunity, skin and eyes.', 'Slow carbs and fibre give steady energy.'], recipeIds: [] },
    { keys: ['dark chocolate', 'chocolate amargo', 'cacao', 'cacau', 'cocoa'], name: 'Cacao / dark chocolate', vitamins: ['B2', 'B3'], minerals: ['Magnesium', 'Iron', 'Copper'], antioxidants: ['Flavanols', 'Catechins'], benefits: ['Flavanols support blood flow, blood pressure and mood.', 'Magnesium-rich — choose 70%+ with low added sugar.'], recipeIds: ['brigadeiro', 'fudge-brownie'] },
    { keys: ['greek yogurt', 'iogurte', 'yogur', 'yogurt', 'kefir'], name: 'Greek yogurt / kefir', vitamins: ['B12', 'Riboflavin'], minerals: ['Calcium', 'Phosphorus'], antioxidants: ['—'], benefits: ['Live probiotics support a healthy gut microbiome and digestion.', 'High protein keeps you full and supports muscle.'], recipeIds: ['berry-cheesecake'] },
    { keys: ['chia', 'linhaça', 'flax', 'linseed'], name: 'Chia / flax seeds', vitamins: ['B1'], minerals: ['Calcium', 'Magnesium', 'Phosphorus'], antioxidants: ['Lignans', 'Caffeic acid'], benefits: ['Omega-3 ALA and soluble fibre support gut, heart and fullness.', 'Lignans have antioxidant and hormone-balancing effects.'], recipeIds: [] },
    // — fruits —
    { keys: ['apple', 'maçã', 'manzana', 'mela'], name: 'Apple', vitamins: ['Vitamin C'], minerals: ['Potassium'], antioxidants: ['Quercetin', 'Catechins', 'Chlorogenic acid'], benefits: ['Pectin fibre feeds gut bacteria and steadies blood sugar.', 'Quercetin supports the heart and lowers inflammation.'], recipeIds: [] },
    { keys: ['orange', 'laranja', 'naranja'], name: 'Orange', vitamins: ['Vitamin C', 'Folate', 'Thiamin'], minerals: ['Potassium'], antioxidants: ['Hesperidin', 'Beta-cryptoxanthin'], benefits: ['Loaded with vitamin C for immunity and collagen.', 'Flavonoids support blood vessels and blood pressure.'], recipeIds: [] },
    { keys: ['lemon', 'limão', 'limón'], name: 'Lemon', vitamins: ['Vitamin C'], minerals: ['Potassium'], antioxidants: ['Hesperidin', 'Limonene'], benefits: ['Vitamin C and citrate support immunity and may lower kidney-stone risk.', 'Polyphenols aid digestion.'], recipeIds: ['lemon-tart'] },
    { keys: ['mango', 'manga'], name: 'Mango', vitamins: ['Vitamin C', 'Vitamin A', 'Folate'], minerals: ['Copper', 'Potassium'], antioxidants: ['Beta-carotene', 'Mangiferin'], benefits: ['Beta-carotene and vitamin C support skin, eyes and immunity.', 'Enzymes and fibre aid digestion.'], recipeIds: [] },
    { keys: ['pineapple', 'abacaxi', 'piña', 'ananas'], name: 'Pineapple', vitamins: ['Vitamin C'], minerals: ['Manganese'], antioxidants: ['Bromelain', 'Flavonoids'], benefits: ['Bromelain enzyme aids digestion and lowers inflammation.', 'Manganese supports bones and metabolism.'], recipeIds: [] },
    { keys: ['watermelon', 'melancia', 'sandía'], name: 'Watermelon', vitamins: ['Vitamin C', 'Vitamin A'], minerals: ['Potassium'], antioxidants: ['Lycopene', 'Citrulline'], benefits: ['Hydrating; lycopene supports heart and skin.', 'Citrulline supports blood flow.'], recipeIds: [] },
    { keys: ['grape', 'uva'], name: 'Grapes', vitamins: ['Vitamin K', 'Vitamin C'], minerals: ['Potassium'], antioxidants: ['Resveratrol', 'Anthocyanins'], benefits: ['Resveratrol supports heart and longevity pathways.', 'Polyphenols protect blood vessels.'], recipeIds: [] },
    { keys: ['kiwi'], name: 'Kiwi', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Potassium'], antioxidants: ['Lutein', 'Polyphenols'], benefits: ['Very high vitamin C for immunity.', 'Fibre and the enzyme actinidin ease digestion and sleep.'], recipeIds: [] },
    { keys: ['pomegranate', 'romã', 'granada'], name: 'Pomegranate', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Potassium'], antioxidants: ['Punicalagins', 'Anthocyanins'], benefits: ['Punicalagins are powerful antioxidants for heart and arteries.', 'Anti-inflammatory polyphenols.'], recipeIds: [] },
    { keys: ['papaya', 'mamão'], name: 'Papaya', vitamins: ['Vitamin C', 'Vitamin A', 'Folate'], minerals: ['Potassium'], antioxidants: ['Beta-carotene', 'Lycopene'], benefits: ['Papain enzyme aids digestion.', 'Carotenoids support skin and eyes.'], recipeIds: [] },
    { keys: ['raspberr', 'framboesa', 'frambuesa'], name: 'Raspberries', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Manganese'], antioxidants: ['Ellagic acid', 'Anthocyanins'], benefits: ['High fibre and ellagic acid, gentle on blood sugar.', 'Anthocyanins fight inflammation.'], recipeIds: ['berry-cheesecake'] },
    { keys: ['blackberr', 'amora', 'mora'], name: 'Blackberries', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Manganese'], antioxidants: ['Anthocyanins', 'Ellagic acid'], benefits: ['Deep antioxidants for brain and cell protection.', 'Fibre supports the gut.'], recipeIds: [] },
    { keys: ['cherry', 'cereja', 'cereza'], name: 'Cherries', vitamins: ['Vitamin C'], minerals: ['Potassium'], antioxidants: ['Anthocyanins', 'Melatonin'], benefits: ['Anthocyanins lower inflammation; natural melatonin supports sleep.'], recipeIds: [] },
    { keys: ['coconut', 'coco'], name: 'Coconut', vitamins: ['Folate'], minerals: ['Manganese', 'Copper', 'Iron'], antioxidants: ['Phenolic acids'], benefits: ['MCT fats give quick energy; fibre supports the gut.'], recipeIds: ['coconut-kisses'] },
    { keys: ['grapefruit', 'toranja', 'pomelo'], name: 'Grapefruit', vitamins: ['Vitamin C', 'Vitamin A'], minerals: ['Potassium'], antioxidants: ['Naringin', 'Lycopene'], benefits: ['Low-sugar citrus with antioxidants; may support metabolism. (Can interact with some medications.)'], recipeIds: [] },
    // — vegetables —
    { keys: ['broccoli', 'brócolis', 'brócoli'], name: 'Broccoli', vitamins: ['Vitamin C', 'Vitamin K', 'Folate'], minerals: ['Potassium'], antioxidants: ['Sulforaphane', 'Lutein'], benefits: ['Sulforaphane supports detox pathways and lowers inflammation.', 'Fibre and vitamin C for gut and immunity.'], recipeIds: [] },
    { keys: ['kale', 'couve'], name: 'Kale', vitamins: ['Vitamin K', 'Vitamin A', 'Vitamin C'], minerals: ['Calcium', 'Manganese'], antioxidants: ['Lutein', 'Quercetin', 'Kaempferol'], benefits: ['Extremely nutrient-dense; vitamin K for bones, lutein for eyes.'], recipeIds: [] },
    { keys: ['carrot', 'cenoura', 'zanahoria'], name: 'Carrot', vitamins: ['Vitamin A', 'Vitamin K', 'Biotin'], minerals: ['Potassium'], antioxidants: ['Beta-carotene', 'Lutein'], benefits: ['Beta-carotene supports eyes, skin and immunity.'], recipeIds: [] },
    { keys: ['tomato', 'tomate'], name: 'Tomato', vitamins: ['Vitamin C', 'Vitamin K', 'Folate'], minerals: ['Potassium'], antioxidants: ['Lycopene', 'Beta-carotene'], benefits: ['Lycopene supports heart and skin (even better absorbed cooked).'], recipeIds: [] },
    { keys: ['bell pepper', 'pimentão', 'pimiento'], name: 'Bell pepper', vitamins: ['Vitamin C', 'Vitamin A', 'B6'], minerals: ['Potassium'], antioxidants: ['Beta-carotene', 'Quercetin'], benefits: ['Exceptionally high vitamin C for immunity and collagen.'], recipeIds: [] },
    { keys: ['cucumber', 'pepino'], name: 'Cucumber', vitamins: ['Vitamin K'], minerals: ['Potassium'], antioxidants: ['Flavonoids', 'Cucurbitacins'], benefits: ['Hydrating and low-calorie; supports skin and digestion.'], recipeIds: [] },
    { keys: ['beet', 'beterraba', 'remolacha'], name: 'Beetroot', vitamins: ['Folate'], minerals: ['Manganese', 'Potassium'], antioxidants: ['Betalains', 'Nitrates'], benefits: ['Dietary nitrates support blood flow and blood pressure.', 'Betalains are anti-inflammatory.'], recipeIds: [] },
    { keys: ['cauliflower', 'couve-flor', 'coliflor'], name: 'Cauliflower', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Potassium'], antioxidants: ['Glucosinolates', 'Sulforaphane'], benefits: ['Cruciferous compounds support detox; fibre for the gut.'], recipeIds: [] },
    { keys: ['onion', 'cebola', 'cebolla'], name: 'Onion', vitamins: ['Vitamin C', 'B6'], minerals: ['Manganese'], antioxidants: ['Quercetin', 'Sulfur compounds'], benefits: ['Quercetin and prebiotics support heart and gut.'], recipeIds: [] },
    { keys: ['mushroom', 'cogumelo', 'champiñón'], name: 'Mushrooms', vitamins: ['B vitamins', 'Vitamin D'], minerals: ['Selenium', 'Copper'], antioxidants: ['Ergothioneine', 'Selenium'], benefits: ['Ergothioneine is a unique antioxidant; supports immunity.'], recipeIds: [] },
    { keys: ['pumpkin', 'abóbora', 'calabaza'], name: 'Pumpkin', vitamins: ['Vitamin A', 'Vitamin C'], minerals: ['Potassium'], antioxidants: ['Beta-carotene', 'Alpha-carotene'], benefits: ['Beta-carotene for eyes, skin and immunity.'], recipeIds: [] },
    { keys: ['asparagus', 'aspargo', 'espárrago'], name: 'Asparagus', vitamins: ['Vitamin K', 'Folate'], minerals: ['Copper'], antioxidants: ['Glutathione', 'Rutin'], benefits: ['Prebiotic fibre and folate; a gentle natural diuretic.'], recipeIds: [] },
    { keys: ['cabbage', 'repolho'], name: 'Cabbage', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Manganese'], antioxidants: ['Glucosinolates', 'Anthocyanins'], benefits: ['Cruciferous; supports digestion and detox.'], recipeIds: [] },
    { keys: ['celery', 'aipo', 'apio'], name: 'Celery', vitamins: ['Vitamin K'], minerals: ['Potassium'], antioxidants: ['Apigenin', 'Luteolin'], benefits: ['Apigenin and potassium support blood pressure; hydrating.'], recipeIds: [] },
    { keys: ['zucchini', 'abobrinha', 'calabacín'], name: 'Zucchini', vitamins: ['Vitamin C', 'B6'], minerals: ['Potassium'], antioxidants: ['Lutein', 'Zeaxanthin'], benefits: ['Light and hydrating; lutein for eyes.'], recipeIds: [] },
    // — legumes —
    { keys: ['lentil', 'lentilha', 'lenteja'], name: 'Lentils', vitamins: ['Folate', 'B1'], minerals: ['Iron', 'Magnesium', 'Zinc'], antioxidants: ['Polyphenols'], benefits: ['Plant protein + fibre steady blood sugar and feed the gut.', 'Iron and folate for energy.'], recipeIds: [] },
    { keys: ['chickpea', 'grão-de-bico', 'garbanzo'], name: 'Chickpeas', vitamins: ['Folate', 'B6'], minerals: ['Iron', 'Magnesium'], antioxidants: ['Polyphenols'], benefits: ['Protein and fibre for fullness and steady energy.'], recipeIds: [] },
    { keys: ['black bean', 'feijão', 'frijol'], name: 'Beans', vitamins: ['Folate'], minerals: ['Iron', 'Magnesium'], antioxidants: ['Anthocyanins'], benefits: ['Resistant starch and fibre feed gut bacteria; steady blood sugar.'], recipeIds: [] },
    { keys: ['edamame', 'soy', 'soja'], name: 'Edamame / soy', vitamins: ['Folate', 'Vitamin K'], minerals: ['Iron', 'Magnesium'], antioxidants: ['Isoflavones'], benefits: ['Complete plant protein; isoflavones support hormones and heart.'], recipeIds: [] },
    // — nuts & seeds —
    { keys: ['walnut', 'noz', 'nuez'], name: 'Walnuts', vitamins: ['B6'], minerals: ['Magnesium', 'Copper'], antioxidants: ['Omega-3 ALA', 'Polyphenols'], benefits: ['Plant omega-3 for brain and heart; anti-inflammatory.'], recipeIds: [] },
    { keys: ['cashew', 'castanha de caju', 'anacardo'], name: 'Cashews', vitamins: ['Vitamin K'], minerals: ['Magnesium', 'Copper', 'Zinc'], antioxidants: ['Polyphenols'], benefits: ['Magnesium and healthy fats for heart and muscles.'], recipeIds: [] },
    { keys: ['pumpkin seed', 'semente de abóbora', 'pepita'], name: 'Pumpkin seeds', vitamins: ['Vitamin E'], minerals: ['Magnesium', 'Zinc', 'Iron'], antioxidants: ['Vitamin E', 'Carotenoids'], benefits: ['Zinc and magnesium for immunity, sleep and hormones.'], recipeIds: [] },
    { keys: ['sunflower seed', 'semente de girassol', 'girasol'], name: 'Sunflower seeds', vitamins: ['Vitamin E', 'B1'], minerals: ['Magnesium', 'Selenium'], antioxidants: ['Vitamin E'], benefits: ['Vitamin E protects skin and cells.'], recipeIds: [] },
    { keys: ['sesame', 'gergelim', 'sésamo'], name: 'Sesame seeds', vitamins: ['B1'], minerals: ['Calcium', 'Iron', 'Magnesium'], antioxidants: ['Sesamin', 'Lignans'], benefits: ['Calcium and lignans support bones and hormones.'], recipeIds: [] },
    { keys: ['brazil nut', 'castanha do pará', 'nuez de brasil'], name: 'Brazil nuts', vitamins: ['Vitamin E'], minerals: ['Selenium', 'Magnesium'], antioxidants: ['Selenium'], benefits: ['One nut covers daily selenium for thyroid and antioxidant defense.'], recipeIds: [] },
    { keys: ['peanut', 'amendoim', 'maní', 'cacahuete'], name: 'Peanuts', vitamins: ['Niacin', 'Folate', 'Vitamin E'], minerals: ['Magnesium'], antioxidants: ['Resveratrol'], benefits: ['Protein and healthy fats for fullness.'], recipeIds: ['pb-fudge'] },
    { keys: ['pistachio', 'pistache'], name: 'Pistachios', vitamins: ['B6'], minerals: ['Potassium', 'Copper'], antioxidants: ['Lutein', 'Zeaxanthin'], benefits: ['Protein, fibre and eye-protective antioxidants.'], recipeIds: [] },
    // — grains —
    { keys: ['quinoa'], name: 'Quinoa', vitamins: ['Folate', 'B6'], minerals: ['Magnesium', 'Iron', 'Manganese'], antioxidants: ['Quercetin', 'Kaempferol'], benefits: ['Complete plant protein with all amino acids; naturally gluten-free.'], recipeIds: [] },
    { keys: ['brown rice', 'arroz integral'], name: 'Brown rice', vitamins: ['B1', 'B6'], minerals: ['Magnesium', 'Manganese'], antioxidants: ['Phenolic acids'], benefits: ['Whole-grain fibre for steady energy and gut health.'], recipeIds: [] },
    // — proteins —
    { keys: ['chicken', 'frango', 'pollo'], name: 'Chicken breast', vitamins: ['B6', 'B3', 'B12'], minerals: ['Selenium', 'Phosphorus'], antioxidants: ['—'], benefits: ['Lean complete protein for muscle and satiety.'], recipeIds: [] },
    { keys: ['beef', 'carne', 'res'], name: 'Beef', vitamins: ['B12', 'B6'], minerals: ['Iron', 'Zinc', 'Selenium'], antioxidants: ['—'], benefits: ['Highly absorbable iron, zinc and B12 for energy and immunity.'], recipeIds: [] },
    { keys: ['tuna', 'atum', 'atún'], name: 'Tuna', vitamins: ['B12', 'Vitamin D', 'B3'], minerals: ['Selenium', 'Iodine'], antioxidants: ['—'], benefits: ['Lean protein with omega-3 and selenium.'], recipeIds: [] },
    { keys: ['sardine', 'sardinha', 'sardina'], name: 'Sardines', vitamins: ['B12', 'Vitamin D'], minerals: ['Calcium', 'Selenium'], antioxidants: ['Omega-3 EPA/DHA'], benefits: ['Omega-3, calcium and vitamin D for heart and bones.'], recipeIds: [] },
    { keys: ['shrimp', 'camarão', 'camarón'], name: 'Shrimp', vitamins: ['B12'], minerals: ['Selenium', 'Iodine', 'Zinc'], antioxidants: ['Astaxanthin'], benefits: ['Lean protein with the antioxidant astaxanthin.'], recipeIds: [] },
    { keys: ['tofu'], name: 'Tofu', vitamins: ['Folate'], minerals: ['Calcium', 'Iron', 'Magnesium'], antioxidants: ['Isoflavones'], benefits: ['Plant protein with isoflavones; supports heart and hormones.'], recipeIds: [] },
    // — fats, spices & ferments —
    { keys: ['olive oil', 'azeite', 'aceite de oliva'], name: 'Olive oil', vitamins: ['Vitamin E', 'Vitamin K'], minerals: ['—'], antioxidants: ['Oleocanthal', 'Polyphenols'], benefits: ['Oleocanthal is anti-inflammatory like ibuprofen; heart-protective monounsaturated fat.'], recipeIds: [] },
    { keys: ['cinnamon', 'canela'], name: 'Cinnamon', vitamins: ['—'], minerals: ['Manganese'], antioxidants: ['Cinnamaldehyde', 'Polyphenols'], benefits: ['May help steady blood sugar and adds sweetness without sugar.'], recipeIds: [] },
    { keys: ['matcha', 'green tea', 'chá verde', 'té verde'], name: 'Matcha / green tea', vitamins: ['—'], minerals: ['Manganese'], antioxidants: ['EGCG', 'Catechins', 'L-theanine'], benefits: ['EGCG antioxidants with L-theanine for calm focus and metabolism.'], recipeIds: [] },
    { keys: ['black pepper', 'pimenta do reino', 'pimienta'], name: 'Black pepper', vitamins: ['—'], minerals: ['Manganese'], antioxidants: ['Piperine'], benefits: ['Piperine boosts absorption of curcumin and other nutrients.'], recipeIds: [] },
    { keys: ['kimchi'], name: 'Kimchi', vitamins: ['Vitamin K', 'Vitamin C'], minerals: ['Iron'], antioxidants: ['Probiotics'], benefits: ['Fermented probiotics support gut and immunity.'], recipeIds: [] },
    { keys: ['sauerkraut', 'chucrute'], name: 'Sauerkraut', vitamins: ['Vitamin C', 'Vitamin K'], minerals: ['Iron'], antioxidants: ['Probiotics'], benefits: ['Fermented fibre and probiotics for gut health.'], recipeIds: [] },
    // — anti-inflammatory powerhouses & gaps —
    { keys: ['mackerel', 'cavala', 'caballa'], name: 'Mackerel', vitamins: ['B12', 'Vitamin D'], minerals: ['Selenium'], antioxidants: ['Omega-3 EPA/DHA'], benefits: ['One of the richest omega-3 fish — strongly anti-inflammatory for heart and brain.'], recipeIds: [] },
    { keys: ['anchovy', 'anchova', 'anchoa'], name: 'Anchovies', vitamins: ['B12', 'Niacin'], minerals: ['Selenium', 'Calcium'], antioxidants: ['Omega-3 EPA/DHA'], benefits: ['Tiny but loaded with anti-inflammatory omega-3 and minerals.'], recipeIds: [] },
    { keys: ['hemp seed', 'hemp', 'cânhamo'], name: 'Hemp seeds', vitamins: ['Vitamin E'], minerals: ['Magnesium', 'Zinc', 'Iron'], antioxidants: ['Omega-3 ALA', 'Polyphenols'], benefits: ['Balanced omega-3:6 and complete protein; anti-inflammatory and filling.'], recipeIds: [] },
    { keys: ['arugula', 'rúcula', 'rocket'], name: 'Arugula', vitamins: ['Vitamin K', 'Folate', 'Vitamin A'], minerals: ['Calcium'], antioxidants: ['Glucosinolates', 'Nitrates'], benefits: ['Cruciferous greens with nitrates for blood flow and anti-inflammatory glucosinolates.'], recipeIds: [] },
    { keys: ['chard', 'acelga'], name: 'Swiss chard', vitamins: ['Vitamin K', 'Vitamin A', 'Vitamin C'], minerals: ['Magnesium', 'Potassium'], antioxidants: ['Betalains', 'Flavonoids'], benefits: ['Betalains and magnesium support anti-inflammatory balance and blood sugar.'], recipeIds: [] },
    { keys: ['bok choy', 'pak choi'], name: 'Bok choy', vitamins: ['Vitamin C', 'Vitamin K', 'Vitamin A'], minerals: ['Calcium', 'Potassium'], antioxidants: ['Glucosinolates', 'Quercetin'], benefits: ['Cruciferous; quercetin and vitamin C calm inflammation.'], recipeIds: [] },
    { keys: ['watercress', 'agrião', 'berro'], name: 'Watercress', vitamins: ['Vitamin K', 'Vitamin C', 'Vitamin A'], minerals: ['Calcium'], antioxidants: ['Glucosinolates', 'Lutein'], benefits: ['One of the most nutrient-dense greens; anti-inflammatory glucosinolates.'], recipeIds: [] },
    { keys: ['artichoke', 'alcachofra', 'alcachofa'], name: 'Artichoke', vitamins: ['Folate', 'Vitamin C', 'Vitamin K'], minerals: ['Magnesium'], antioxidants: ['Cynarin', 'Polyphenols', 'Silymarin'], benefits: ['Among the highest-antioxidant vegetables; supports liver and digestion.'], recipeIds: [] },
    { keys: ['leek', 'alho-poró', 'puerro'], name: 'Leek', vitamins: ['Vitamin K', 'Vitamin A'], minerals: ['Manganese'], antioxidants: ['Kaempferol', 'Allicin', 'Polyphenols'], benefits: ['Allium prebiotics and kaempferol support gut and blood vessels.'], recipeIds: [] },
    { keys: ['fennel', 'erva-doce', 'funcho', 'hinojo'], name: 'Fennel', vitamins: ['Vitamin C'], minerals: ['Potassium', 'Manganese'], antioxidants: ['Anethole', 'Quercetin'], benefits: ['Anethole eases bloating and has anti-inflammatory action.'], recipeIds: [] },
    { keys: ['rosemary', 'alecrim', 'romero'], name: 'Rosemary', vitamins: ['—'], minerals: ['—'], antioxidants: ['Rosmarinic acid', 'Carnosic acid'], benefits: ['Rosmarinic acid is strongly anti-inflammatory and supports memory.'], recipeIds: [] },
    { keys: ['oregano', 'orégano', 'orégão'], name: 'Oregano', vitamins: ['Vitamin K'], minerals: ['Iron', 'Manganese'], antioxidants: ['Carvacrol', 'Thymol', 'Rosmarinic acid'], benefits: ['Carvacrol is antimicrobial and anti-inflammatory; very high antioxidant density.'], recipeIds: [] },
    { keys: ['basil', 'manjericão', 'albahaca'], name: 'Basil', vitamins: ['Vitamin K', 'Vitamin A'], minerals: ['Manganese'], antioxidants: ['Eugenol', 'Flavonoids'], benefits: ['Eugenol calms inflammation; supports digestion and mood.'], recipeIds: [] },
    { keys: ['parsley', 'salsa', 'salsinha'], name: 'Parsley', vitamins: ['Vitamin K', 'Vitamin C', 'Vitamin A'], minerals: ['Iron'], antioxidants: ['Apigenin', 'Luteolin'], benefits: ['Apigenin is anti-inflammatory; rich in vitamin K and C.'], recipeIds: [] },
    { keys: ['cilantro', 'coentro'], name: 'Cilantro', vitamins: ['Vitamin K', 'Vitamin A'], minerals: ['—'], antioxidants: ['Quercetin', 'Polyphenols'], benefits: ['Quercetin and polyphenols support detox and lower inflammation.'], recipeIds: [] },
    { keys: ['clove', 'cravo', 'clavo'], name: 'Cloves', vitamins: ['Vitamin K'], minerals: ['Manganese'], antioxidants: ['Eugenol'], benefits: ['Among the highest antioxidant spices; eugenol is potently anti-inflammatory.'], recipeIds: [] },
    { keys: ['seaweed', 'nori', 'alga', 'kelp'], name: 'Seaweed', vitamins: ['Folate', 'Vitamin K'], minerals: ['Iodine', 'Iron', 'Calcium'], antioxidants: ['Fucoxanthin', 'Polyphenols'], benefits: ['Iodine for the thyroid; fucoxanthin is anti-inflammatory.'], recipeIds: [] },
    { keys: ['miso'], name: 'Miso', vitamins: ['Vitamin K', 'B vitamins'], minerals: ['Manganese', 'Zinc'], antioxidants: ['Probiotics', 'Isoflavones'], benefits: ['Fermented probiotics plus isoflavones for gut and hormone balance.'], recipeIds: [] },
    { keys: ['cottage cheese', 'queijo cottage', 'requeijão'], name: 'Cottage cheese', vitamins: ['B12', 'Riboflavin'], minerals: ['Calcium', 'Phosphorus', 'Selenium'], antioxidants: ['—'], benefits: ['Slow casein protein keeps you full overnight; calcium for bones.'], recipeIds: [] },
    { keys: ['kombucha'], name: 'Kombucha', vitamins: ['B vitamins'], minerals: ['—'], antioxidants: ['Probiotics', 'Polyphenols'], benefits: ['Fermented tea with probiotics and tea polyphenols for the gut (watch added sugar).'], recipeIds: [] }
  ];
  function wholeFoodMatch(text) {
    const t2 = String(text || '').toLowerCase();
    if (!t2) return null;
    return WHOLE_FOODS.find((w) => w.keys.some((k) => t2.includes(k))) || null;
  }

  // Integrative lens: how each element (vitamin/mineral/antioxidant) supports the
  // endocrine, neurological and hormonal systems. Benefits of the ELEMENTS, applied to the food.
  const ELEMENT_SYSTEMS = [
    [['magnesium'], { endo: 'insulin sensitivity & blood-sugar control', neuro: 'calms the nervous system and supports sleep', horm: 'helps regulate cortisol, the stress hormone' }],
    [['vitamin d'], { endo: 'supports insulin function', neuro: 'mood and cognition', horm: 'a building block for sex hormones' }],
    [['selenium'], { endo: 'converts thyroid hormone to its active form', horm: 'thyroid balance' }],
    [['iodine'], { endo: 'raw material for thyroid hormones' }],
    [['zinc'], { endo: 'thyroid and insulin', horm: 'testosterone and fertility', neuro: 'neurotransmitter signaling' }],
    [['b6'], { neuro: 'makes serotonin, dopamine and GABA', horm: 'eases PMS by balancing estrogen and progesterone' }],
    [['b12'], { neuro: 'nerve health, focus and energy' }],
    [['folate'], { neuro: 'neurotransmitter synthesis and mood', horm: 'supports estrogen metabolism' }],
    [['omega-3', 'omega 3', 'dha', 'epa', ' ala'], { neuro: 'brain structure and mood', endo: 'insulin sensitivity and lower inflammation', horm: 'building blocks for hormones' }],
    [['choline'], { neuro: 'makes acetylcholine for memory' }],
    [['potassium'], { endo: 'blood pressure and adrenal balance' }],
    [['anthocyanin', 'flavanol', 'flavonoid', 'catechin', 'polyphenol', 'pterostilbene'], { neuro: 'more blood flow to the brain, memory', endo: 'steadier blood sugar' }],
    [['vitamin c'], { endo: 'helps lower cortisol after stress', horm: 'supports the adrenal glands' }],
    [['curcumin'], { neuro: 'raises BDNF for brain health and mood', endo: 'improves insulin sensitivity' }],
    [['vitamin e'], { neuro: 'protects brain cells', horm: 'reproductive support' }],
    [['calcium'], { neuro: 'nerve signaling', horm: 'eases PMS symptoms' }],
    [['beta-carotene', 'vitamin a'], { horm: 'thyroid and reproductive health' }],
    [['manganese'], { endo: 'blood sugar and thyroid support' }],
    [['iron'], { neuro: 'oxygen to the brain for focus', endo: 'thyroid function' }],
    [['gingerol', 'shogaol'], { endo: 'supports blood-sugar balance', neuro: 'eases nausea via the gut-brain axis' }],
    [['astaxanthin', 'lutein', 'zeaxanthin'], { neuro: 'protects brain and eyes from oxidative stress' }]
  ];
  // Localize a system phrase via HLC_SYS (keyed by the English phrase); English is the fallback.
  function sysL(p) { if (!p) return p; const m = window.HLC_SYS || {}; const tbl = m[curLang()]; return (tbl && tbl[p]) || p; }
  // Localized food benefits via HLC_WF (keyed by English food name); English array is the fallback.
  function localizedBenefits(wf) { const m = window.HLC_WF || {}; const tbl = m[curLang()]; const loc = tbl && tbl[wf.name]; return (Array.isArray(loc) && loc.length) ? loc : wf.benefits; }
  function integrativeSystems(wf) {
    const pool = [].concat(wf.vitamins || [], wf.minerals || [], wf.antioxidants || []).join(' | ').toLowerCase();
    const b = { endo: [], neuro: [], horm: [] };
    const add = (s, v) => { if (v && b[s].indexOf(v) === -1) b[s].push(v); };
    for (const [keys, sys] of ELEMENT_SYSTEMS) {
      if (keys.some((k) => pool.includes(k))) { add('endo', sysL(sys.endo)); add('neuro', sysL(sys.neuro)); add('horm', sysL(sys.horm)); }
    }
    const txt = (wf.benefits || []).join(' ').toLowerCase();
    if (/probiotic|kefir|yogurt|iogurte/.test(txt)) { add('neuro', sysL('feeds the gut-brain axis for mood')); add('horm', sysL('supports estrogen balance via the gut')); }
    if (/fibre|fiber|beta-glucan/.test(txt)) add('endo', sysL('slows sugar absorption for steadier insulin'));
    return b;
  }
  // Plain-language "what this nutrient does for you" — turns the bare nutrient list in the
  // Scan explainer into a teaching list. Each entry maps nutrient keywords -> an i18n id;
  // the localized text lives in i18n.js as `ng_<id>` (t() falls back to English).
  const NUTRIENT_DOES = [
    [['vitamin c'], 'vitamin_c'],
    [['vitamin d'], 'vitamin_d'],
    [['vitamin k'], 'vitamin_k'],
    [['vitamin e'], 'vitamin_e'],
    [['vitamin a', 'beta-carotene', 'beta carotene', 'alpha-carotene', 'cryptoxanthin'], 'vitamin_a'],
    [['b12'], 'b12'],
    [['b6'], 'b6'],
    [['folate'], 'folate'],
    [['riboflavin'], 'riboflavin'],
    [['niacin'], 'niacin'],
    [['thiamine', 'thiamin'], 'thiamine'],
    [['b vitamins', 'b-vitamins', 'b vitamin'], 'b_vitamins'],
    [['magnesium'], 'magnesium'],
    [['zinc'], 'zinc'],
    [['iron'], 'iron'],
    [['calcium'], 'calcium'],
    [['potassium'], 'potassium'],
    [['selenium'], 'selenium'],
    [['iodine'], 'iodine'],
    [['phosphorus'], 'phosphorus'],
    [['manganese'], 'manganese'],
    [['copper'], 'copper'],
    [['omega-3', 'omega 3', 'dha', 'epa'], 'omega3'],
    [['probiotic'], 'probiotic'],
    [['prebiotic', 'inulin'], 'prebiotic'],
    [['anthocyanin'], 'anthocyanin'],
    [['polyphenol'], 'polyphenol'],
    [['flavonoid', 'flavanol', 'catechin', 'epicatechin', 'egcg'], 'flavonoid'],
    [['lutein', 'zeaxanthin', 'astaxanthin'], 'lutein'],
    [['carotenoid'], 'carotenoid'],
    [['curcumin'], 'curcumin'],
    [['gingerol', 'shogaol'], 'gingerol'],
    [['sulforaphane', 'glucosinolate', 'indole'], 'sulforaphane'],
    [['lycopene'], 'lycopene'],
    [['quercetin'], 'quercetin'],
    [['resveratrol', 'pterostilbene'], 'resveratrol'],
    [['ellagic', 'punicalagin'], 'ellagic'],
    [['isoflavone'], 'isoflavone'],
    [['chlorophyll'], 'chlorophyll'],
    [['fucoxanthin'], 'fucoxanthin'],
    [['allicin'], 'allicin'],
    [['l-theanine', 'theanine'], 'theanine'],
    [['betalain'], 'betalain'],
    [['sesamin', 'lignan'], 'sesamin'],
    [['oleocanthal'], 'oleocanthal'],
    [['choline'], 'choline'],
  ];
  function nutrientGloss(name) {
    const n = String(name || '').toLowerCase().trim();
    if (!n || n === '—') return '';
    const m = window.HLC_NG || {};
    const lang = curLang();
    const tbl = m[lang] || m.en || {};
    for (const [keys, id] of NUTRIENT_DOES) {
      if (keys.some((k) => n.includes(k))) return tbl[id] || (m.en && m.en[id]) || '';
    }
    return '';
  }
  function nutrientRows(arr) {
    const items = (arr || []).filter((x) => x && x !== '—');
    if (!items.length) return '';
    return items.map((x) => { const g = nutrientGloss(x); return `<div class="nrow"><b>${esc(x)}</b>${g ? `<span>${esc(g)}</span>` : ''}</div>`; }).join('');
  }
  // Anti-inflammatory rating from a food's compounds (scales across the whole base).
  const ANTI_INFLAM_COMPOUNDS = ['omega-3', 'omega 3', 'dha', 'epa', ' ala', 'curcumin', 'gingerol', 'shogaol', 'anthocyanin', 'polyphenol', 'flavanol', 'flavonoid', 'catechin', 'egcg', 'oleocanthal', 'sulforaphane', 'glucosinolate', 'quercetin', 'resveratrol', 'ellagic', 'punicalagin', 'lycopene', 'astaxanthin', 'betalain', 'probiotic', 'sesamin', 'lignan', 'allicin', 'l-theanine'];
  function antiInflamLevel(wf) {
    const pool = [].concat(wf.antioxidants || [], wf.benefits || []).join(' ').toLowerCase();
    const n = ANTI_INFLAM_COMPOUNDS.filter((k) => pool.includes(k)).length;
    const explicit = /anti-inflammat|inflammation|inflamm/.test(pool);
    if (n >= 2 || (explicit && n >= 1)) return 'high';
    if (n >= 1 || explicit) return 'med';
    return '';
  }
  // Foods that SUPPORT the body's own detox pathways (liver/gut/kidneys) — support, not "cure".
  const DETOX_COMPOUNDS = ['glucosinolate', 'sulforaphane', 'cynarin', 'silymarin', 'chlorophyll', 'betalain', 'allicin', 'indole', 'fucoxanthin'];
  function detoxSupport(wf) {
    const pool = [].concat(wf.antioxidants || [], wf.benefits || []).join(' ').toLowerCase();
    return /detox|liver|cleanse|kidney/.test(pool) || DETOX_COMPOUNDS.some((k) => pool.includes(k));
  }
  // Foods that support gut barrier & microbiome (the body's first line vs. pathogens) — support, not "cure".
  function gutSupport(wf) {
    const pool = [].concat(wf.antioxidants || [], wf.benefits || []).join(' ').toLowerCase();
    return /probiotic|prebiotic|fermented|microbiome|gut|beta-glucan|inulin|fibre|fiber/.test(pool);
  }
  function functionalTags(wf) {
    const out = [];
    const ai = antiInflamLevel(wf);
    if (ai === 'high') out.push(['clean', t('diet_antiinflam')]);
    else if (ai === 'med') out.push(['', t('diet_antiinflam_mild')]);
    if (detoxSupport(wf)) out.push(['', t('diet_detox')]);
    if (gutSupport(wf)) out.push(['', t('diet_gut')]);
    return out;
  }
  function originInfo(p) {
    const tidy = (s) => String(s || '').split(',').map((x) => x.replace(/^[a-z]+:/, '').replace(/-/g, ' ').trim()).filter(Boolean);
    const origins = p.origins ? tidy(p.origins) : (p.origins_tags || []).map((t) => String(t).replace(/^[a-z]+:/, '').replace(/-/g, ' '));
    const made = tidy(p.manufacturing_places);
    return { origins: [...new Set(origins)], made: [...new Set(made)] };
  }

  function cleanScore(p) {
    const n = p.nutriments || {};
    const nova = p.nova_group;
    const ns = (p.nutriscore_grade || '').toLowerCase();
    const ing = (p.ingredients_text || '').toLowerCase();
    const additives = (p.additives_tags || []).length;
    let score = ({ 1: 42, 2: 30, 3: 16, 4: 4 }[nova] ?? 18);
    score += ({ a: 20, b: 15, c: 10, d: 5, e: 0 }[ns] ?? 8);
    const sugars = n.sugars_100g ?? n.sugars ?? 0;
    if (sugars > 22) score -= 14; else if (sugars > 10) score -= 7;
    if ((n.fiber_100g ?? 0) >= 5) score += 6;
    if ((n.proteins_100g ?? 0) >= 10) score += 6;
    score -= clamp(additives * 3, 0, 18);
    const anti = ANTI_INFLAM.filter((k) => ing.includes(k)).length;
    const inf = INFLAM.filter((k) => ing.includes(k)).length;
    score += clamp(anti * 2, 0, 10) - clamp(inf * 2, 0, 14);
    score = Math.round(clamp(score, 3, 99));
    const antiPct = clamp(Math.round(50 + (anti - inf) * 12 + (nova ? (3 - nova) * 8 : 0)), 6, 96);
    const flags = [];
    if (nova) flags.push({ k: nova >= 4 ? 'bad' : nova === 3 ? 'warn' : 'good', t: 'Processing level', s: `NOVA ${nova} — ${['', 'unprocessed', 'few ingredients', 'processed', 'ultra-processed'][nova]}`, v: nova >= 4 ? 'High' : nova === 3 ? 'Caution' : 'Good' });
    if (sugars) flags.push({ k: sugars > 22 ? 'bad' : sugars > 10 ? 'warn' : 'good', t: 'Sugar load', s: `${Math.round(sugars)}g per 100g`, v: sugars > 22 ? 'High' : sugars > 10 ? 'Caution' : 'Good' });
    if (additives) flags.push({ k: additives > 3 ? 'bad' : 'warn', t: 'Additives', s: `${additives} additive${additives > 1 ? 's' : ''} detected`, v: 'Caution' });
    if ((n.proteins_100g ?? 0) >= 8) flags.push({ k: 'good', t: 'Protein', s: `${Math.round(n.proteins_100g)}g per 100g`, v: 'Good' });
    if (anti) flags.push({ k: 'good', t: 'Whole-food signals', s: `${anti} anti-inflammatory ingredient${anti > 1 ? 's' : ''}`, v: 'Good' });
    return { score, band: band(score), antiPct, flags };
  }
  // Inflammation load + the anti-inflammatory swap for each driver (reuses the brand's blog swaps).
  function inflammationLoad(p) {
    const n = p.nutriments || {}; const ing = (p.ingredients_text || '').toLowerCase();
    const nova = p.nova_group; const sugars = n.sugars_100g ?? n.sugars ?? 0;
    const drivers = []; let pts = 0;
    if (sugars > 22) { drivers.push({ name: `Added sugar — ${Math.round(sugars)}g/100g`, swap: 'fresh berries, or cinnamon, ginger & vanilla for sweetness without the spike' }); pts += 2; }
    else if (sugars > 10) { drivers.push({ name: `Added sugar — ${Math.round(sugars)}g/100g`, swap: 'a touch of dates or fruit instead of refined sugar' }); pts += 1; }
    if (['sunflower oil', 'soybean oil', 'canola', 'rapeseed', 'vegetable oil', 'corn oil', 'palm oil'].some((k) => ing.includes(k))) { drivers.push({ name: 'Refined seed / vegetable oils (omega-6)', swap: 'extra-virgin olive oil, avocado or coconut oil' }); pts += 2; }
    if (/high fructose|glucose syrup|corn syrup|glucose-fructose/.test(ing)) { drivers.push({ name: 'High-fructose / glucose syrup', swap: 'whole fruit, or make the HLC version below' }); pts += 1; }
    if (/hydrogenated/.test(ing)) { drivers.push({ name: 'Hydrogenated oils (trans fat)', swap: 'real butter, olive oil or a nut butter' }); pts += 2; }
    if (/nitrite|\bnitrate|bacon|sausage|salami|\bham\b/.test(ing)) { drivers.push({ name: 'Cured meat (nitrites)', swap: 'fresh fish, eggs or legumes' }); pts += 1; }
    const badAdd = harmfulItems(p).filter((h) => h.sev === 'bad').length;
    if (badAdd) { drivers.push({ name: `${badAdd} additive${badAdd > 1 ? 's' : ''} worth skipping`, swap: 'a short, real-food ingredient list' }); pts += badAdd >= 3 ? 2 : 1; }
    if (nova >= 4) { pts += 1; if (!drivers.length) drivers.push({ name: 'Ultra-processed (NOVA 4)', swap: 'a less-processed option, or make it at home' }); }
    pts -= Math.min(ANTI_INFLAM.filter((k) => ing.includes(k)).length, 2);
    const level = pts >= 3 ? 'high' : pts >= 1 ? 'moderate' : 'low';
    return { level, drivers };
  }
  function boostTips(p) {
    const ing = (p.ingredients_text || '').toLowerCase(); const n = p.nutriments || {}; const tips = [];
    if (/turmeric|cúrcuma|curcuma/.test(ing)) tips.push('Add a pinch of black pepper and a little fat — it makes turmeric’s curcumin far more absorbable.');
    if ((n.sugars_100g ?? 0) > 10) tips.push('Pair it with protein or a healthy fat (nuts, yogurt) to blunt the blood-sugar spike.');
    tips.push('Enjoy it after a meal rather than on an empty stomach for a gentler glucose curve.');
    return tips.slice(0, 2);
  }

  // Quality of an owned HLC recipe atom (whole-food → high quality).
  function recipeQuality(r) {
    const ing = r.ingredients.join(' ').toLowerCase();
    const anti = ANTI_INFLAM.filter((k) => ing.includes(k)).length;
    const fiber = parseInt(r.macros.fiber, 10) || 0;
    let score = 72 + anti * 3 + (fiber >= 4 ? 6 : fiber >= 2 ? 3 : 0);
    score = Math.round(clamp(score, 70, 97));
    return { score, band: band(score), anti };
  }

  const $ = (s) => document.querySelector(s);
  const el = (id) => document.getElementById(id);
  const PROTO_CODE = 'gut-reset-7day';
  const PROTO_PRICE = 19;
  // Real product line (covers + gated PDFs in KV via /api/download).
  const PROGRAMS = {
    bundle: { code: 'gut-transformation', title: '30-Day Gut Transformation', price: 47, cover: '/assets/covers/cover-gut-transformation-paid.png', file: 'gut-transformation', blurb: 'The complete 30-day functional gut protocol + all 4 FullScript supplement protocols.' },
    free: { title: '5-Day Gut Reset', cover: '/assets/covers/cover-gut-reset-free.png', pdf: '/assets/programs/5-day-gut-reset.pdf', blurb: 'A functional 5-day reset to end bloating and rebuild energy — yours free.' },
    protocols: [
      { title: 'Gut Reset', benefit: 'Rebuild the microbiome & calm bloating', file: 'protocol-gut-reset' },
      { title: 'GLP-1 Natural Support', benefit: 'Curb cravings & support satiety, naturally', file: 'protocol-glp1' },
      { title: 'Hormonal Balance', benefit: 'Steady energy, mood & cycle support', file: 'protocol-hormonal' },
      { title: 'Anti-Inflammatory Foundation', benefit: 'Lower the inflammation load at the source', file: 'protocol-anti-inflammatory' }
    ]
  };
  const isMember = () => state.entitlements.has(CLUB);
  const hasBundle = () => isMember() || state.entitlements.has('gut-transformation');
  const isFav = (id) => state.favorites.has(id);
  const loggedIn = () => !!state.user;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ------------------------------- API client ------------------------------ */
  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (store.token) headers.authorization = `Bearer ${store.token}`;
    const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'request_failed'), { status: res.status, data });
    return data;
  }

  function applyAccount(data) {
    if (data.user) state.user = data.user;
    if (data.favorites) state.favorites = new Set(data.favorites);
    if (data.entitlements) state.entitlements = new Set(data.entitlements);
    // Only adopt the server's assessment when it actually has one — an account that
    // just did the guest onboarding already has a local answer; a null from a brand-new
    // server record must never wipe it out and force the wellness check-in a 2nd time.
    if (data.assessment) state.assessment = data.assessment;
    // Adopt the server-side week plan (source of truth across devices); if the server has
    // none but this device just built one, push it up.
    if (data.week && data.week.days) { state.week = data.week; store.week = data.week; }
    else if (state.week) { pushWeekState(); }
  }

  /* --------------------------------- toast --------------------------------- */
  let toastTimer;
  function toast(msg) {
    const t = el('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* ------------------------------- favorites ------------------------------- */
  async function toggleFav(id) {
    const adding = !isFav(id);
    if (adding) state.favorites.add(id); else state.favorites.delete(id);
    render();
    if (loggedIn()) {
      try {
        const data = adding
          ? await api('/api/favorites', { method: 'POST', body: { recipeId: id } })
          : await api(`/api/favorites/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.favorites = new Set(data.favorites); render();
      } catch { toast('Could not sync — try again.'); }
    } else {
      store.localFavs = [...state.favorites];
      if (adding) toast('Saved on this device. Sign in to sync everywhere.');
    }
  }

  /* ---------------------------------- auth --------------------------------- */
  function openAuth(intent) {
    state.authIntent = intent || null;
    el('authEmail').value = state.user?.email || '';
    showAuthStep('email');
    el('authModal').classList.add('open');
  }
  function closeAuth() { el('authModal').classList.remove('open'); }
  function showAuthStep(step) {
    el('authStepEmail').style.display = step === 'email' ? 'block' : 'none';
    el('authStepCode').style.display = step === 'code' ? 'block' : 'none';
    (step === 'email' ? el('authEmail') : el('authCode')).focus();
  }

  async function requestCode() {
    const email = el('authEmail').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('Enter a valid email.');
    el('authSend').disabled = true;
    try {
      const r = await api('/api/auth/request-code', { method: 'POST', body: { email } });
      state._email = email;
      el('authCodeHint').textContent = `We sent a 6-digit code to ${email}.`;
      showAuthStep('code');
      if (r.devCode) { el('authCode').value = r.devCode; el('authCodeHint').textContent = `Dev mode — code ${r.devCode} pre-filled.`; } // dev only
    } catch (e) {
      toast(e.status === 429 ? 'Too many requests — wait a bit.' : 'Could not send the code.');
    } finally { el('authSend').disabled = false; }
  }

  async function verifyCode() {
    const code = el('authCode').value.replace(/\D/g, '');
    if (code.length !== 6) return toast('Enter the 6-digit code.');
    el('authVerify').disabled = true;
    try {
      const localBefore = [...state.favorites];
      const data = await api('/api/auth/verify', { method: 'POST', body: { email: state._email, code } });
      store.token = data.token;
      applyAccount(data);
      // Guest already answered the onboarding (goals/energy) but the server has nothing
      // yet for this brand-new account — push it up instead of asking a 2nd time.
      if (state.assessment && !data.assessment) { try { await api('/api/assessment', { method: 'POST', body: state.assessment }); } catch (e) {} }
      // Merge device favorites into the account.
      for (const id of localBefore) {
        if (!state.favorites.has(id)) {
          try { const r = await api('/api/favorites', { method: 'POST', body: { recipeId: id } }); state.favorites = new Set(r.favorites); } catch {}
        }
      }
      store.localFavs = [];
      closeAuth(); render();
      toast(`Welcome${state.user.name ? ', ' + state.user.name : ''}.`);
      const intent = state.authIntent; state.authIntent = null;
      if (state.pendingPay) { const c = state.pendingPay; state.pendingPay = null; openPayReview(c.body, c.display); }
      else if (state.pendingCheckout) { const b = state.pendingCheckout; state.pendingCheckout = null; startCheckout(b); }
      else if (intent === 'assessment' || !state.assessment) openAssessment(); // onboarding baseline
    } catch (e) {
      toast(e.status === 401 ? 'Wrong or expired code.' : 'Could not verify.');
    } finally { el('authVerify').disabled = false; }
  }

  function signOut() { store.token = ''; state.user = null; state.entitlements = new Set(); state.assessment = null; state.favorites = new Set(store.localFavs); render(); toast('Signed out.'); }

  /* -------------------------------- checkout ------------------------------- */
  let payBody = null, payDisplay = null, embeddedCheckout = null;
  function openPayReview(body, d) {
    payBody = body; payDisplay = d;
    el('payReview').style.display = 'block';
    el('embedded').style.display = 'none'; el('embedded').innerHTML = '';
    el('payGo').disabled = false; el('payGo').textContent = 'Complete secure checkout →';
    el('payBody').innerHTML = `
      ${d.cover ? `<img class="payCover" src="${d.cover}" alt=""/>` : ''}
      <h2 class="serif">${esc(d.title)}</h2>
      <p class="paySub">${esc(d.sub || '')}</p>
      <div class="payPrice">${esc(d.price)}</div>
      ${d.note ? `<p class="payNote">${esc(d.note)}</p>` : ''}
      ${d.included ? `<ul class="payList">${d.included.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
    el('payModal').classList.add('open');
  }
  function joinClub(plan) {
    const loggedDays = Object.keys(state.log).filter((d) => dayLogged(d)).length;
    const engaged = !!state.week || loggedDays >= 2;
    openPayReview({ plan }, {
      title: 'HLC Club Membership',
      sub: plan === 'annual' ? 'Annual — 2 months free' : 'Monthly · cancel anytime',
      price: plan === 'annual' ? '$69 / year' : '$9 / month',
      note: engaged ? wt('pay_engaged', "You've already planned your week and started tracking — this unlocks the whole companion.") : wt('pay_note', 'Your whole functional-nutrition companion, in one membership.'),
      included: [
        `Every recipe — ${RECIPES.length}+ with real photos, breakfast to dessert, new weekly`,
        'Your week auto-planned → one-tap grocery list',
        'Your Coach, unlimited — it knows your plan and how you feel',
        'Clean Check scanner + Rate my Plate, no daily limit',
        'Daily check-in, streak & progress, synced across devices',
        'Every functional protocol'
      ]
    });
  }
  function buyProtocol(code) {
    if (code === 'gut-transformation') openPayReview({ protocol: code }, { title: '30-Day Gut Transformation', sub: 'Complete Bundle — includes all 4 FullScript protocols', price: '$47 one-time', cover: '/assets/covers/cover-gut-transformation-paid.png', included: ['30-day functional gut protocol', '4 FullScript supplement protocols', 'Lifetime PDF access'] });
    else openPayReview({ protocol: code }, { title: 'HLC Program', price: 'One-time' });
  }
  function closePay() {
    el('payModal').classList.remove('open');
    if (embeddedCheckout) { try { embeddedCheckout.destroy(); } catch {} embeddedCheckout = null; }
  }
  async function payNow() {
    if (!loggedIn()) { state.pendingPay = { body: payBody, display: payDisplay }; closePay(); openAuth('pay'); toast('Create your account first — one tap.'); return; }
    await mountEmbedded(payBody);
  }
  async function mountEmbedded(body) {
    const go = el('payGo'); go.disabled = true; const orig = go.textContent; go.textContent = 'Loading secure checkout…';
    try {
      const r = await api('/api/checkout', { method: 'POST', body: { ...body, embedded: true } });
      if (!r.clientSecret) { if (r.url) { location.href = r.url; return; } throw new Error('no_secret'); }
      if (!window.Stripe) await loadScript('https://js.stripe.com/v3/');
      if (embeddedCheckout) { try { embeddedCheckout.destroy(); } catch {} }
      embeddedCheckout = await window.Stripe(STRIPE_PK).initEmbeddedCheckout({ clientSecret: r.clientSecret });
      el('payReview').style.display = 'none';
      el('embedded').style.display = 'block';
      embeddedCheckout.mount('#embedded');
    } catch (e) {
      go.disabled = false; go.textContent = orig;
      toast(e.status === 501 ? 'Checkout is being connected.' : 'Could not load checkout — try again.');
    }
  }
  function checkoutOrAuth(body) {
    if (!loggedIn()) { state.pendingCheckout = body; openAuth('checkout'); toast('Create your account first — one tap.'); return; }
    startCheckout(body);
  }
  async function startCheckout(body) {
    toast('Opening secure checkout…');
    try {
      const { url } = await api('/api/checkout', { method: 'POST', body });
      if (url) location.href = url; else toast('Checkout is not available yet.');
    } catch (e) {
      toast(e.status === 501 ? 'Checkout is being connected.' : 'Could not start checkout.');
    }
  }
  async function downloadPaid(file, title) {
    if (!loggedIn()) { openAuth(); return toast('Sign in to download.'); }
    toast('Preparing your download…');
    try {
      const res = await fetch(API + '/api/download?file=' + encodeURIComponent(file), { headers: { authorization: `Bearer ${store.token}` } });
      if (!res.ok) return toast(res.status === 403 ? 'Unlock with the bundle or Club.' : 'Could not download.');
      const blobUrl = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = blobUrl; a.download = (title || file) + '.pdf';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    } catch { toast('Download failed — try again.'); }
  }

  // After Stripe redirect: poll /api/me until the webhook grants the entitlement.
  async function handleCheckoutReturn() {
    const params = new URLSearchParams(location.search);
    const status = params.get('checkout');
    if (!status) return;
    history.replaceState({}, '', location.pathname);
    if (status === 'cancel') return toast('Checkout canceled.');
    if (status === 'success') {
      toast('Payment received — unlocking your access…');
      const before = state.entitlements.size;
      let grew = false;
      for (let i = 0; i < 6; i++) {
        try { applyAccount(await api('/api/me')); } catch {}
        if (state.entitlements.size > before || isMember()) { grew = true; break; }
        await new Promise((r) => setTimeout(r, 1500));
      }
      render();
      toast(grew ? 'Unlocked — enjoy.' : 'Almost there — refresh in a moment.');
    }
  }

  /* -------------------------------- rendering ------------------------------- */
  const lockSvg = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3" stroke-linecap="round"/></svg>';

  /* ---- store-grade states: illustrated empty, error+retry, skeleton loaders ---- */
  const STATE_ICON = {
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4-4"/></svg>',
    heart: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-4.5-7-10a4 4 0 017-2.6A4 4 0 0119 11c0 5.5-7 10-7 10z"/></svg>',
    box: '<svg viewBox="0 0 24 24"><path d="M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8"/></svg>',
    plate: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/></svg>',
    offline: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M18.4 15.4A4 4 0 0016 8h-1.26A6 6 0 006 8.5M4.6 9.6A4 4 0 006 17h9"/></svg>'
  };
  const refreshSvg = '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 11-3-6.7L21 8M21 3.5V8h-4.5"/></svg>';
  function emptyBox(icon, title, body) {
    return `<div class="empty">${STATE_ICON[icon] || ''}<b>${esc(title)}</b>${esc(body)}</div>`;
  }
  // Error state with a retry affordance. `retryAttr` is a data-* attribute wired via delegation.
  function errorBox(title, body, retryAttr) {
    return `<div class="empty err">${STATE_ICON.offline}<b>${esc(title)}</b><span class="ebody">${esc(body)}</span>`
      + (retryAttr ? `<button class="btn ghost retry" ${retryAttr}>${refreshSvg}<span>Try again</span></button>` : '')
      + `</div>`;
  }
  // Skeleton that mirrors the real Clean Check result (scanned header → score → flags).
  function cleanSkeleton() {
    const flags = Array.from({ length: 4 }, () => `<div class="skFlag"><span class="sk skDot"></span><div style="flex:1"><div class="sk skLine" style="width:42%"></div></div><div class="sk skLine" style="width:38px;height:9px"></div></div>`).join('');
    return `<div aria-hidden="true">
      <div class="skScan"><div class="sk skThumb"></div><div style="flex:1"><div class="sk skLine" style="width:30%;height:9px"></div><div class="sk skLine" style="width:64%;margin-top:9px;height:15px"></div></div></div>
      <div class="skRow"><div class="sk skRing"></div><div style="flex:1"><div class="sk skLine" style="width:44%;height:20px;border-radius:20px"></div><div class="sk skLine" style="width:92%;margin-top:11px"></div><div class="sk skLine" style="width:74%;margin-top:7px"></div></div></div>
      <div class="sk" style="height:9px;margin:6px 0 16px;border-radius:6px"></div>
      ${flags}
    </div><span class="sr-only">Checking product…</span>`;
  }
  function plateSkeleton() {
    return `<div aria-hidden="true"><div class="skRow"><div class="sk skRing"></div><div style="flex:1"><div class="sk skLine" style="width:46%;height:20px;border-radius:20px"></div><div class="sk skLine" style="width:88%;margin-top:11px"></div></div></div>
      <div class="skPlate"><span class="sk skPill"></span><span class="sk skPill" style="width:104px"></span><span class="sk skPill" style="width:76px"></span></div></div><span class="sr-only">Reading your plate…</span>`;
  }

  function filtered() {
    const q = state.query.toLowerCase();
    return RECIPES.filter((r) => {
      const lr = L(r);
      const text = [r.title, r.desc, r.goals.join(' '), r.tags.join(' '), r.ingredients.join(' '), lr.title, lr.desc, (lr.ingredients || []).join(' ')].join(' ').toLowerCase();
      const dp = r.daypart || 'dessert';
      const matchQ = !q || text.includes(q);
      const matchG = state.goal === 'All' || r.goals.includes(state.goal);
      const matchD = state.daypart === 'All' || dp === state.daypart.toLowerCase();
      return matchQ && matchG && matchD;
    });
  }

  function macroBar(m) {
    const cells = [['kcal', m.kcal], ['protein', m.protein], ['carbs', m.carbs], ['fat', m.fat], ['fiber', m.fiber]];
    return `<div class="macros">${cells.map(([k, v], i) => `<div class="mc${i === 0 ? ' hl' : ''}"><b>${esc(v)}</b><span>${k}</span></div>`).join('')}</div>`;
  }

  function card(r) {
    r = L(r);
    const locked = r.level === 'club' && !isMember();
    return `<article class="recipe${locked ? ' locked' : ''}" data-open="${r.id}">
      <div class="thumb" data-ph="${esc((r.title[0] || 'H').toUpperCase())}"><img src="${r.image}" alt="${esc(r.title)}" loading="lazy" onerror="this.closest('.thumb').classList.add('noimg');this.remove()"/>
        ${r.level === 'club' ? `<span class="badge ${isMember() ? 'member' : ''}">${isMember() ? 'Club' : lockSvg + ' Club'}</span>` : '<span class="badge free">Free</span>'}
        <button class="fav ${isFav(r.id) ? 'on' : ''}" data-fav="${r.id}" aria-label="Save">${isFav(r.id) ? '★' : '☆'}</button>
      </div>
      <div class="rbody">
        <b>${esc(r.title)}</b><p>${esc(r.desc)}</p>
        <div class="chips-sm">${r.goals.slice(0, 2).map((g) => `<span>${esc(g)}</span>`).join('')}<span class="kcal">${r.macros.kcal} kcal</span></div>
      </div>
    </article>`;
  }

  function renderDiscover() {
    el('daypartChips').innerHTML = DAYPARTS.map((d) => `<button class="chip ${d === state.daypart ? 'active' : ''}" data-daypart="${d}">${window.t ? window.t('dp_' + d.toLowerCase()) : d}</button>`).join('');
    el('goalChips').innerHTML = GOALS.map((g) => `<button class="chip ${g === state.goal ? 'active' : ''}" data-goal="${g}">${g}</button>`).join('');
    const goalsOpen = state.goal !== 'All' || state._goalsOpen;
    el('goalChips').classList.toggle('open', goalsOpen);
    el('goalsToggle').classList.toggle('open', goalsOpen);
    renderWellnessCard();
    const tuned = tunedGoals();
    let list = filtered();
    const browsing = state.goal === 'All' && state.daypart === 'All' && !state.query;
    if (tuned.length && state.goal === 'All' && !state.query) {
      list = [...list].sort((a, b) => (b.goals.some((g) => tuned.includes(g)) ? 1 : 0) - (a.goals.some((g) => tuned.includes(g)) ? 1 : 0));
      el('discoverHint').textContent = state.assessment ? `Tuned to: ${state.assessment.goals.join(' · ')}` : 'personalized after your check-in';
    } else {
      el('discoverHint').textContent = '';
    }
    const head = el('discHead');
    if (head) {
      head.innerHTML = browsing
        ? esc(wt('disc_recommended', 'Recommended for you'))
        : `${esc(wt('disc_results', 'Matching recipes'))}<span class="secCount">${list.length}</span>`;
    }
    if (!list.length) { el('recipeList').innerHTML = emptyBox('search', 'Nothing here yet', 'Try another goal or search.'); return; }
    // Unfiltered, the feed was 26 identical cards in one unbroken column — nothing to
    // navigate by, no sense of how much is left. Keep the personalized picks on top
    // (that's the promise of the header), then break the tail into meals you can scan.
    if (!browsing || list.length < 9) { el('recipeList').innerHTML = list.map(card).join(''); return; }
    const TOP = 3;
    const top = list.slice(0, TOP);
    const rest = list.slice(TOP);
    const order = DAYPARTS.filter((d) => d !== 'All').map((d) => d.toLowerCase());
    const groups = order.map((slot) => ({ slot, items: rest.filter((r) => (r.daypart || 'dessert') === slot) })).filter((g) => g.items.length);
    const other = rest.filter((r) => order.indexOf(r.daypart || 'dessert') < 0);
    if (other.length) groups.push({ slot: 'dessert', items: other });
    el('recipeList').innerHTML = top.map(card).join('')
      + groups.map((g) => `<div class="sec-h">${esc(wt('dp_' + g.slot, g.slot))}<span class="secCount">${g.items.length}</span></div>${g.items.map(card).join('')}`).join('');
  }
  function renderWellnessCard() {
    const c = el('wellnessCard');
    if (!c) return;
    // Never stack two full-weight promo cards — the Week card (above, in the DOM)
    // already owns this real estate until a week exists.
    if (!state.week) { c.innerHTML = ''; return; }
    const a = state.assessment;
    if (!loggedIn() && !a) {
      // Guest on-ramp: surface the personalization wow + the free magnet up front.
      c.innerHTML = `<div class="welcomeCard">
        <div class="eyebrow">New here? Start free</div>
        <b class="serifTitle">Recipes tuned to your body</b>
        <p>Take the 60-second wellness check-in — we personalize your recipes and hand you the free 5-Day Gut Reset.</p>
        <button class="btn fill" data-assess>Start free check-in</button>
        <a class="btn ghost" href="/assets/programs/5-day-gut-reset.pdf" target="_blank" rel="noopener" style="text-decoration:none">Just the free guide (PDF)</a>
      </div>`;
      return;
    }
    // The onboarding-only assessment (goals + energy, no createdAt) is intentionally
    // partial — it never asked sleep/focus/digestion, so it can't render a real
    // baseline. Fall back to the same lightweight prompt rather than show empty bars.
    if (!a || !a.createdAt) {
      c.innerHTML = `<button class="wellPrompt" id="wellStart"><div><div class="eyebrow">60-second check-in</div><b>Personalize your HLC Club</b><p>Tell us how you've been feeling — we tune your recipes and track how far you come.</p></div><span class="ago">→</span></button>`;
      return;
    }
    const dims = [['Energy', a.energy], ['Sleep', a.sleep], ['Focus', a.focus], ['Digestion', a.digestion]];
    const days = Math.floor((Date.now() - new Date(a.createdAt).getTime()) / 86400000);
    const due = days >= 30;
    c.innerHTML = `<div class="wellCard"><div class="wellTop"><div class="eyebrow">Your wellness baseline</div><button class="wellRetake" id="wellStart">${due ? 'Re-check now' : 'Update'}</button></div>
      <div class="wellDims">${dims.map(([k, v]) => `<div><span class="wellBar"><i style="width:${(v || 0) * 20}%"></i></span><small>${k}</small></div>`).join('')}</div>
      <p class="wellNote">${due ? '30 days in — re-check to see what changed.' : `Day ${days} of 30 · we'll re-check to show your progress.`}</p></div>`;
  }
  // ---- Wellness assessment flow ----
  const assessDraft = { energy: 0, sleep: 0, focus: 0, digestion: 0, inflammation: 0, goals: new Set() };
  function openAssessment() {
    const a = state.assessment;
    assessDraft.energy = a?.energy || 0; assessDraft.sleep = a?.sleep || 0; assessDraft.focus = a?.focus || 0; assessDraft.digestion = a?.digestion || 0; assessDraft.inflammation = a?.inflammation || 0;
    assessDraft.goals = new Set(a?.goals || []);
    renderAssessment();
    el('assessModal').classList.add('open');
  }
  function renderAssessment() {
    el('assessBody').innerHTML = ASSESS_Q.map((q) => `
      <div class="aq"><div class="aql">${q.label}</div>${q.sub ? `<div class="aqs">${q.sub}</div>` : ''}
        <div class="ascale" data-akey="${q.key}">${[1, 2, 3, 4, 5].map((n) => `<i class="${assessDraft[q.key] >= n ? 'on' : ''}" data-aval="${n}"></i>`).join('')}</div>
        <div class="aends"><span>${q.lo}</span><span>${q.hi}</span></div></div>`).join('')
      + `<div class="aq"><div class="aql">What matters most to you?</div><div class="agoals">${WGOALS.map((g) => `<button class="gchip ${assessDraft.goals.has(g) ? 'on' : ''}" data-agoal="${g}">${g}</button>`).join('')}</div></div>`;
  }
  function closeAssess() { el('assessModal').classList.remove('open'); }
  async function saveAssessmentFlow() {
    if (!loggedIn()) { closeAssess(); openAuth('assessment'); return; }
    const answered = ASSESS_Q.some((q) => assessDraft[q.key] > 0) || assessDraft.goals.size;
    if (!answered) return toast('Tap a few answers first.');
    el('assessSave').disabled = true;
    try {
      const data = await api('/api/assessment', { method: 'POST', body: { energy: assessDraft.energy, sleep: assessDraft.sleep, focus: assessDraft.focus, digestion: assessDraft.digestion, inflammation: assessDraft.inflammation, goals: [...assessDraft.goals] } });
      applyAccount(data); closeAssess(); render(); toast('Baseline saved — your app is tuned to you.');
    } catch { toast('Could not save — try again.'); } finally { el('assessSave').disabled = false; }
  }

  // ---- Personal profile (You/Saved tab) — cycle toggle + condition selector. Both are
  // device-only (store.cycle / store.conditions); NOT onboarding (ADR: asking about cycle
  // or a health condition on slide 1 reads as clinical intake, not welcome).
  function renderPersonal() {
    const host = el('personalCard'); if (!host) return;
    const cycle = store.cycle; const conds = store.conditions.items || [];
    const has = (id) => conds.some((i) => i.id === id);
    const other = conds.find((i) => i.id === 'other');
    const catalog = CONDITIONS.map((c) => `<button class="gchip${has(c.id) ? ' on' : ''}" data-condtoggle="${c.id}">${esc(wt(c.key, c.label))}</button>`).join('');
    const otherChip = other ? `<button class="gchip on" data-condtoggle="other">${esc(other.label)}</button>` : '';
    // Summary line, so the card is discoverable and its STATE is legible without opening
    // it — "on" must never be a thing you can only learn by expanding a closed panel.
    // Deliberately counts, never names, the selected conditions (see the mask note below).
    const sumParts = [cycle.enabled ? wt('personal_sum_cycle_on', 'Cycle tracking on') : wt('personal_sum_cycle_off', 'Cycle tracking off')];
    if (conds.length) sumParts.push(conds.length + ' ' + (conds.length === 1 ? wt('personal_sum_note_one', 'note') : wt('personal_sum_note_many', 'notes')));
    const summary = sumParts.join(' · ');
    // data-clarity-mask: this whole card is eixo A/B (cycle + condition), the two axes the
    // ADR says are device-only with equal weight — Clarity session-records page TEXT by
    // default (decision_hlc_protein_claim_review L1), and even the enabled/disabled toggle
    // STATE (a CSS class in playback, no text needed) is itself the sensitive category. The
    // whole container is masked, not just individual chips, so a future edit here (e.g. the
    // "other" chip becoming removable, which re-renders the free-text label as page text
    // instead of an input) can't reopen the hole without deliberately removing the attribute.
    const open = host.querySelector('.pDetails') ? host.querySelector('.pDetails').open : false;
    host.innerHTML = `<details class="pDetails" data-clarity-mask="True"${open ? ' open' : ''}>
      <summary>
        <span class="pdIcon"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"/><path d="M5.5 20a6.5 6.5 0 0113 0" stroke-linecap="round"/></svg></span>
        <span class="pdTx"><b>${esc(wt('personal_h', 'Your profile'))}</b><small>${esc(summary)}</small></span>
        <span class="pdArrow" aria-hidden="true">›</span>
      </summary>
      <div class="pdBody">
      <p class="leadp">${esc(wt('personal_p', 'Optional, and it stays on this device only — never synced or shared.'))}</p>
      <div class="pRow">
        <button class="pToggle" data-cycletoggle type="button">
          <span class="pToggleTx"><b>${wt('cycle_h', 'Track my menstrual cycle')}</b><small>${wt('cycle_sub', 'Get phase-aware food suggestions')}</small></span>
          <span class="pSwitch${cycle.enabled ? ' on' : ''}"><i></i></span>
        </button>
        ${cycle.enabled ? `<div class="pCycleFields">
          <label>${wt('cycle_start', 'Cycle start date')}<input type="date" id="cycleStart" value="${cycle.startISO || ''}" max="${todayKey()}"></label>
          <label>${wt('cycle_len', 'Average length (days)')}<input type="number" id="cycleLen" min="18" max="45" value="${cycle.lenDays || 28}"></label>
        </div>` : ''}
      </div>
      <div class="pRow">
        <div class="pToggleTx"><b>${wt('cond_h', "Anything you're carrying right now?")}</b><small>${wt('cond_sub', 'We keep the tone gentler and suggest calmer rituals — this never leaves your device.')}</small></div>
        <div class="agoals pConds">${catalog}${otherChip}</div>
        <div class="pOtherRow"><input type="text" id="condOther" maxlength="40" placeholder="${esc(wt('cond_other_ph', 'Something else (optional)'))}"/><button class="btn em" data-condother type="button">${wt('cond_add', 'Add')}</button></div>
        <p class="pCrisis">${esc(wt('coach_disc', 'Educational functional-nutrition guidance — not medical advice, diagnosis or treatment. In a crisis (US) call or text 988.'))}</p>
      </div>
      </div>
    </details>`;
  }
  function renderSaved() {
    const favs = RECIPES.filter((r) => isFav(r.id));
    const head = el('savedHead');
    if (favs.length) {
      if (head) head.innerHTML = `${esc(wt('you_saved_h', 'Saved recipes'))}<span class="secCount">${favs.length}</span>`;
      el('savedList').innerHTML = favs.map(card).join(''); return;
    }
    // An empty dashed box teaches nothing — show real recipes to tap the star on,
    // turning the empty state into the exact action it's asking for. The header names
    // what these actually are, so four unsaved recipes can't read as "your saved".
    if (head) head.textContent = wt('you_saved_empty_h', 'Start your library');
    const starter = RECIPES.filter((r) => r.level !== 'club' && r.image).slice(0, 4);
    const syncNote = loggedIn() ? '' : ' ' + wt('saved_hint_sync', 'Sign in to sync across devices.');
    const hint = `<p class="leadp">${esc(wt('saved_hint', 'Tap the star on any recipe to save it here.') + syncNote)}</p>`;
    el('savedList').innerHTML = hint + starter.map(card).join('');
  }
  /* ---------------------- My Week (plan -> grocery -> scan loop) ---------------------- */
  const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const WEEK_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack', 'drink'];
  const weekTodayIdx = () => (new Date().getDay() + 6) % 7; // Mon=0 .. Sun=6
  const wt = (k, f) => (window.t && window.t(k) !== k) ? window.t(k) : f;
  const cartSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 4h2l2 12h9l2-8H7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9.5" cy="19.5" r="1.3"/><circle cx="16.5" cy="19.5" r="1.3"/></svg>';
  const scanSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 8V5a1 1 0 011-1h3M20 8V5a1 1 0 00-1-1h-3M4 16v3a1 1 0 001 1h3M20 16v3a1 1 0 01-1 1h-3M4 12h16" stroke-linecap="round"/></svg>';
  const swapSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8h12l-3-3M20 16H8l3 3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // Friction Engine (decision_hlc_brain_behavioral_system.md, Phase 2): the real friction
  // isn't lack of interest, it's a Tuesday-night 50-minute recipe nobody has the energy for.
  // Weekday lunch/dinner draw from a real-minutes<=20 pool where one exists; weekends draw
  // from the full pool, elaborate recipes included. Two independently shuffled+cycled lists
  // (not one list re-sorted per day) so variety across the week is preserved exactly like the
  // original single-pool version — re-sorting fresh per day would collapse to the same top
  // pick every time instead of walking a shuffled order.
  function orderBySlot(pool, tuned) {
    const scored = pool.map((r) => ({ id: r.id, s: (r.goals || []).some((g) => tuned.includes(g)) ? 1 : 0, k: Math.random() }));
    scored.sort((a, b) => (b.s - a.s) || (a.k - b.k));
    return scored.map((x) => x.id);
  }
  function pickForSlot(slot, count) {
    const tuned = tunedGoals();
    const pool = RECIPES.filter((r) => (r.daypart || '') === slot);
    if (!pool.length) return [];
    const frictionSlot = slot === 'lunch' || slot === 'dinner';
    const general = orderBySlot(pool, tuned);
    const quickPool = frictionSlot ? pool.filter((r) => typeof r.minutes === 'number' && r.minutes <= 20) : [];
    const quick = quickPool.length ? orderBySlot(quickPool, tuned) : null;
    const out = [];
    for (let i = 0; i < count; i++) {
      const weekday = i < 5; // WEEK_DAYS is Mon..Sun, i=0..4 weekday, 5-6 weekend
      const useQuick = frictionSlot && weekday && quick;
      const list = useQuick ? quick : general;
      out.push(list[i % list.length]);
    }
    return out;
  }
  function ensureFreeTaste(days) {
    // Guarantee at least one FREE (unlockable) meal each day so guests taste real value.
    const freeBySlot = {};
    WEEK_SLOTS.forEach((s) => { freeBySlot[s] = RECIPES.filter((r) => (r.daypart || '') === s && r.level === 'free').map((r) => r.id); });
    days.forEach((day) => {
      const hasFree = WEEK_SLOTS.some((s) => { const r = RECIPES.find((x) => x.id === day[s]); return r && r.level === 'free'; });
      if (hasFree) return;
      for (const s of WEEK_SLOTS) { if (freeBySlot[s].length) { day[s] = freeBySlot[s][Math.floor(Math.random() * freeBySlot[s].length)]; break; } }
    });
    return days;
  }
  function buildWeek() {
    const picks = {}; WEEK_SLOTS.forEach((s) => { picks[s] = pickForSlot(s, 7); });
    const days = WEEK_DAYS.map((_, i) => { const day = {}; WEEK_SLOTS.forEach((s) => { day[s] = picks[s][i] || null; }); return day; });
    return { built: new Date().toISOString(), days: ensureFreeTaste(days) };
  }
  function pushWeekState() {
    if (!loggedIn() || !state.week) return;
    try { api('/api/state', { method: 'PUT', body: { week: state.week } }).catch(() => {}); } catch (e) {}
  }
  // Sibling writer to setLog() for `at.plan` only (decision_hlc_brain_behavioral_system.md
  // §4.5) — deliberately does NOT go through setLog(): building/reshuffling a week plan isn't
  // "logging a day" (must never trigger bumpStreak() or change dayLogged()'s truthiness check,
  // which only looks at energy/water/meals). First touch only, same as the other `at` fields.
  function stampPlanTime() {
    const k = todayKey();
    const day = Object.assign({}, state.log[k]);
    const at = Object.assign({}, day.at || {});
    if (!at.first) at.first = nowHM();
    if (!at.plan) at.plan = nowHM();
    day.at = at; state.log[k] = day; store.log = state.log;
  }
  function generateWeek() {
    // The single biggest thing this app does for someone — 7 days of meals appear, the
    // grocery list becomes possible, the Today card gains meals to check off — used to
    // happen in total silence: an empty promo card swapped for a filled one, no sound,
    // no mark, nothing said. A consequence you can't feel isn't an experience, it's a
    // state change. Marked ONCE, on the first build; reshuffling stays quiet on purpose.
    const first = !state.week;
    state.week = buildWeek(); store.week = state.week; state.weekDay = weekTodayIdx();
    stampPlanTime();
    fireEvent('week', 'generate'); renderWeek(); renderToday(); pushWeekState();
    if (!first) return;
    const n = weekPlanRecipes().length;
    haptic([12, 40, 18]);
    const card = el('weekCard'); if (card) burst(card);
    celebrate(wt('week_built_h', 'Your week is planned.'),
      wt('week_built_p', '{n} meals, tuned to your goals. Grocery list is one tap away.').replace('{n}', n),
      '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 9.5h16M8 3v4M16 3v4" stroke-linecap="round"/><path d="M9 14.5l2 2 4-4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');
  }
  function swapWeekSlot(dayIdx, slot) {
    if (!state.week || !state.week.days[dayIdx]) return;
    const cur = state.week.days[dayIdx][slot];
    const others = RECIPES.filter((r) => (r.daypart || '') === slot && r.id !== cur).map((r) => r.id);
    if (!others.length) return;
    state.week.days[dayIdx][slot] = others[Math.floor(Math.random() * others.length)];
    store.week = state.week; stampPlanTime(); renderWeek(); renderToday(); pushWeekState();
  }
  function weekPlanRecipes() {
    const seen = new Set(), ids = [];
    (state.week && state.week.days || []).forEach((d) => WEEK_SLOTS.forEach((s) => { if (d[s] && !seen.has(d[s])) { seen.add(d[s]); ids.push(d[s]); } }));
    return ids.map((id) => RECIPES.find((r) => r.id === id)).filter(Boolean);
  }
  const GROCERY_SKIP = /^(sea salt|salt|black pepper|pepper|salt and pepper|water|cold water|hot water|warm water|ice|ice cubes)\b/i;
  function groceryKey(term) {
    let s = term.toLowerCase().trim();
    s = s.replace(/\bto taste\b/g, '').replace(/[.,]/g, ' ');
    s = s.replace(/^(ripe|large|small|medium|fresh|frozen|organic|raw|cooked|chopped|sliced|diced|minced|ground|shredded|unsweetened|plain|extra)\s+/g, '');
    s = s.replace(/s\b/, ''); // crude singularize
    return s.replace(/\s+/g, ' ').trim();
  }
  function weekGrocery() {
    const recs = weekPlanRecipes();
    const unlocked = recs.filter((r) => !(r.level === 'club' && !isMember()));
    const map = new Map();
    unlocked.forEach((r) => shopItems(r).forEach((it) => {
      if (!it.term || GROCERY_SKIP.test(it.term) || /\bto taste\b/i.test(it.label)) return;
      const key = groceryKey(it.term); if (!key || map.has(key)) return;
      map.set(key, { term: it.term, label: it.label });
    }));
    return { items: [...map.values()], lockedCount: recs.length - unlocked.length };
  }
  function mealBtn(id, dayIdx, slot) {
    const r0 = RECIPES.find((x) => x.id === id);
    const label = wt('dp_' + slot, slot);
    if (!r0) return `<div class="wmeal"><span class="wmealSlot">${label}</span><div class="wmealCard empty">—</div></div>`;
    const r = L(r0);
    const locked = r.level === 'club' && !isMember();
    return `<div class="wmeal"><span class="wmealSlot">${label}</span>
      <button class="wmealCard${locked ? ' locked' : ''}" data-open="${r.id}">
        <img src="${r.image}" alt="" loading="lazy" onerror="this.closest('.wmealCard').classList.add('noimg');this.remove()"/>
        <span class="wmealT">${esc(r.title)}</span><em>${locked ? (lockSvg + ' Club') : (r.macros.kcal + ' kcal')}</em>
      </button>
      <button class="wmealSwap" data-wswap="${dayIdx}:${slot}" aria-label="Swap">${swapSvg}</button></div>`;
  }
  // A stable (non-flickering) 3-photo preview of what the week would look like —
  // deterministic per goal-state, not re-randomized on every unrelated re-render.
  function weekMosaic() {
    const rg = tunedGoals();
    return ['breakfast', 'lunch', 'dinner'].map((s) => {
      const pool = RECIPES.filter((r) => (r.daypart || '') === s && r.image);
      if (!pool.length) return null;
      const tuned = pool.filter((r) => (r.goals || []).some((g) => rg.includes(g)));
      return L((tuned.length ? tuned : pool)[0]);
    }).filter(Boolean);
  }
  function renderWeek() {
    const card = el('weekCard'); const sc = el('weekSaved');
    if (!card) return;
    if (!state.week) {
      const mosaic = weekMosaic();
      const mosaicHtml = mosaic.length ? `<div class="wkMosaic">${mosaic.map((r) => `<span class="wkTile"><img src="${r.image}" alt="" loading="lazy"><b>${esc(r.title)}</b></span>`).join('')}</div>` : '';
      card.innerHTML = `<div class="weekEmpty">${mosaicHtml}<div class="eyebrow">${wt('week_eyebrow', 'Your week')}</div>
        <h3 class="serif">${wt('week_empty_h', 'A week that fits your goal')}</h3>
        <p>${wt('week_empty_p', 'Auto-build a 7-day plan — breakfast, lunch and dinner tuned to you — then get it as one grocery list.')}</p>
        <button class="btn fill" data-weekgen>${wt('week_build', 'Build my week')}</button></div>`;
      if (sc) sc.innerHTML = '';
      return;
    }
    if (state.weekDay == null) state.weekDay = weekTodayIdx();
    const di = state.weekDay, day = state.week.days[di] || {};
    const strip = WEEK_DAYS.map((d, i) => `<button class="wday${i === di ? ' active' : ''}${i === weekTodayIdx() ? ' today' : ''}" data-wday="${i}">${wt('wd_' + d, d.slice(0, 3).toUpperCase())}</button>`).join('');
    const meals = WEEK_SLOTS.map((s) => mealBtn(day[s], di, s)).join('');
    const dayRecs = WEEK_SLOTS.map((s) => RECIPES.find((r) => r.id === day[s])).filter(Boolean);
    const dKcal = dayRecs.reduce((a, r) => a + (parseInt(r.macros.kcal) || 0), 0);
    const dProt = dayRecs.reduce((a, r) => a + (parseInt(r.macros.protein) || 0), 0);
    const total = dayRecs.length ? `<div class="wDayTotal"><span>${wt('week_day_total', 'Your day')}</span><b>~${dKcal} kcal · ${dProt}g ${wt('week_protein', 'protein')}</b></div>` : '';
    card.innerHTML = `<div class="weekHead"><div class="eyebrow">${wt('week_eyebrow', 'Your week')}</div><button class="wLink" data-weekgen>${swapSvg}<span>${wt('week_reroll', 'Reshuffle')}</span></button></div>
      <div class="wstrip">${strip}</div><div class="wmeals">${meals}</div>${total}
      <button class="btn em wGrocery" data-weekgrocery>${cartSvg}<span>${wt('week_grocery', 'Grocery list for the week')}</span></button>`;
    if (sc) sc.innerHTML = `<button class="weekMini" data-weekgoto><div><div class="eyebrow">${wt('week_eyebrow', 'Your week')}</div><b>${wt('week_mini', 'Your 7-day plan')}</b><span>${weekPlanRecipes().length} ${wt('week_meals', 'meals planned')}</span></div><span class="wArrow">›</span></button>`;
  }
  function openGrocery() {
    if (!state.week) return;
    const g = weekGrocery();
    const rows = g.items.map((it) => `<li><label class="gcheck"><input type="checkbox"/><span>${esc(it.label)}</span></label><a class="gBuy" href="https://www.amazon.com/s?k=${encodeURIComponent(it.term)}&tag=${encodeURIComponent(HLC_AMAZON_TAG)}" target="_blank" rel="noopener nofollow sponsored" data-shop="week">Amazon</a></li>`).join('');
    const deliver = HLC_INSTACART_URL + encodeURIComponent(g.items.map((it) => it.term).join(' '));
    const lockNote = g.lockedCount ? `<p class="gLock">${lockSvg}<span>${g.lockedCount} ${wt('week_grocery_locked', 'club meals — join the Club for their full ingredient list.')}</span></p>` : '';
    el('groceryBody').innerHTML = `<div class="sheetTop"><div><div class="eyebrow">${wt('week_eyebrow', 'Your week')}</div><h2 class="serif">${wt('week_grocery_h', 'Your grocery list')}</h2></div><button class="close" data-grocery-close aria-label="Close">×</button></div>
      <p class="gSub">${g.items.length} ${wt('week_grocery_items', 'ingredients across your plan')}</p>
      <ul class="gList">${rows || '<li class="gEmpty">' + wt('week_grocery_empty', 'Build your week to get a grocery list.') + '</li>'}</ul>${lockNote}
      <a class="btn fill" href="${deliver}" target="_blank" rel="noopener nofollow sponsored" data-shop="week">${cartSvg}<span>${wt('week_grocery_deliver', 'Get it all delivered · Instacart')}</span></a>
      <button class="btn em wScan" data-weekscan>${scanSvg}<span>${wt('week_grocery_scan', 'Scan while you shop')}</span></button>`;
    el('groceryModal').classList.add('open');
  }
  function closeGrocery() { el('groceryModal').classList.remove('open'); }

  const flameSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3c1 3-1 4-2 6a4 4 0 108 0c0-2-1-3-1-5 3 2 5 5 5 9a7 7 0 11-14 0c0-3 2-6 4-10z" stroke-linejoin="round"/></svg>';
  window.__hlcPh = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1a4e34"/><stop offset="1" stop-color="#0e2a1d"/></linearGradient></defs><rect width="80" height="80" fill="url(#g)"/></svg>');
  const ouraSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" style="flex:none"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.3"/></svg>';

  /* ---- Motion & celebration — tap feedback + earned delight, never noise ---- */
  function reducedMotion() { try { return matchMedia('(prefers-reduced-motion:reduce)').matches; } catch (e) { return false; } }
  function haptic(pattern) { try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) {} }
  // A small, on-brand gold/emerald particle burst from a tapped element. Never confetti-loud.
  function burst(target) {
    if (!target || reducedMotion()) return;
    const r = target.getBoundingClientRect();
    // A hidden element (a card inside an inactive .section, or one already replaced by a
    // re-render) reports an all-zero rect — the particles would fire from the screen's
    // top-left corner, which reads as a glitch. No anchor, no burst.
    if (!r.width || !r.height) return;
    const wrap = document.createElement('div');
    wrap.className = 'hlcBurst';
    wrap.style.left = (r.left + r.width / 2) + 'px';
    wrap.style.top = (r.top + r.height / 2) + 'px';
    for (let i = 0; i < 9; i++) {
      const dot = document.createElement('i');
      const ang = (Math.PI * 2 * i) / 9 + (Math.random() * 0.4 - 0.2);
      const dist = 24 + Math.random() * 18;
      dot.style.setProperty('--bx', (Math.cos(ang) * dist).toFixed(1) + 'px');
      dot.style.setProperty('--by', (Math.sin(ang) * dist).toFixed(1) + 'px');
      dot.style.animationDelay = Math.round(Math.random() * 50) + 'ms';
      wrap.appendChild(dot);
    }
    document.body.appendChild(wrap);
    setTimeout(() => wrap.remove(), 750);
  }
  // Bigger, rarer celebration banner — day fully logged, streak milestones. Each caller
  // is responsible for its own once-per-milestone dedupe (see checkDayCelebration/checkStreakMilestone).
  let celTimer;
  // `icon` defaults to the flame (streak / consistency). A caller marking something that
  // is not a streak passes its own mark — a flame beside "your week is planned" would be
  // the app's own visual language contradicting the sentence next to it.
  function celebrate(title, sub, icon) {
    const c = el('celebrate'); if (!c) return toast(title);
    c.innerHTML = `<span class="celIcon">${icon || flameSvg}</span><span class="celBody"><b>${esc(title)}</b>${sub ? '<span>' + esc(sub) + '</span>' : ''}</span>`;
    c.classList.add('show');
    haptic([12, 45, 18]);
    clearTimeout(celTimer);
    celTimer = setTimeout(() => c.classList.remove('show'), 3400);
  }
  // Julia: "e' desmotivador para quem nao cumpre streak" — an unbroken-chain streak that
  // resets to 1 on the first missed day punishes exactly the person who's still showing
  // up most of the time, and made the flame pill vanish right when they needed encouragement
  // most. One grace day per calendar week (like Duolingo's streak freeze) means a single
  // missed day doesn't erase weeks of consistency — only 2+ days missed in a row resets.
  function isoWeekOf(dateStr) {
    const dt = new Date(dateStr + 'T00:00:00Z');
    const day = (dt.getUTCDay() + 6) % 7; // Mon=0..Sun=6
    dt.setUTCDate(dt.getUTCDate() - day);
    return dt.toISOString().slice(0, 10);
  }
  // Julia (31/ago): liked YouVersion Bible's streak recovery — a broken streak isn't just
  // silently forgiven (the grace day above) or silently gone, it becomes a real, warm,
  // ACTIVE moment: "you were on a 6-day streak — log today and it's still yours." Pure and
  // read-only so both the UI (offer the moment) and bumpStreak() (honor it) agree on the
  // same truth without a separate persisted "pending recovery" field to fall out of sync.
  // Window is capped (2–4 day gap) so a streak still means something — this isn't "never
  // really breaks," it's "life happens, you have a few days to come back to it."
  function streakAtRisk() {
    const s = store.streak;
    if (!s.last || !s.count || s.count < 3) return null;
    const today = todayKey();
    const gap = Math.round((new Date(today) - new Date(s.last)) / 864e5);
    const graceEligible = gap === 2 && isoWeekOf(today) !== s.graceWeek;
    if (gap >= 2 && gap <= 4 && !graceEligible) return { count: s.count, gapDays: gap };
    return null;
  }
  // lastN(14) etc. — like last7() but for an arbitrary window, oldest -> today.
  function lastN(n) { const o = []; for (let i = n - 1; i >= 0; i--) o.push(new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)); return o; }
  // lapse() — drift/recovery generalized beyond the streak NUMBER (decision_hlc_brain_
  // behavioral_system.md §2 #6/#13). streakAtRisk() is specifically about whether today would
  // break the streak count; lapse() is a different, broader signal — how much of the last two
  // weeks actually got logged, regardless of streak state. It fires when someone returns after
  // a REAL gap (3+ consecutive missed days) with real prior history behind them (guards a
  // brand-new visitor from being told they "lapsed" on a history they never had), and even then
  // only if they logged less than half the window — a couple of busy days isn't a drift.
  // Read-only, like streakAtRisk() — the caller decides which framing wins if both are true.
  function lapse() {
    const today = todayKey();
    const totalEverLogged = Object.keys(state.log).filter(dayLogged).length;
    if (totalEverLogged < 3) return null; // no real history yet — nothing to "return" to
    const days = lastN(14);
    let gap = 0;
    for (let i = days.length - 2; i >= 0; i--) { // walk backward from yesterday
      if (days[i] === today) continue;
      if (dayLogged(days[i])) break;
      gap++;
    }
    if (gap < 3) return null; // 1-2 missed days is normal life, not a drift
    const loggedInWindow = days.filter((d) => d !== today && dayLogged(d)).length;
    if (loggedInWindow >= 6) return null; // still logged roughly half the window — not a real drift
    return { gapDays: gap, loggedInWindow };
  }
  function bumpStreak() {
    const today = todayKey();
    const s = store.streak;
    if (s.last === today) return s;
    const risk = streakAtRisk(); // read BEFORE any mutation below changes what it would answer
    const gap = s.last ? Math.round((new Date(today) - new Date(s.last)) / 864e5) : null;
    if (gap === 1) {
      s.count = (s.count || 0) + 1;
    } else if (gap === 2 && s.last && isoWeekOf(today) !== s.graceWeek) {
      s.count = (s.count || 0) + 1;
      s.graceWeek = isoWeekOf(today); // one grace day spent per week — not infinitely gameable
    } else if (risk) {
      s.count = risk.count + 1; // recovered — logging today restores the streak they were shown
      s.recoveries = (s.recoveries || 0) + 1; // ADR §2 #14 — the "number of returns" stat, groundwork for identity copy
    } else {
      s.count = 1;
    }
    s.last = today; s.best = Math.max(s.best || 0, s.count);
    store.streak = s; return s;
  }
  function renderStreak() {
    const pill = el('streakPill'); if (!pill) return;
    const s = store.streak;
    // bumpStreak() runs on every boot, so a first-ever visitor lands on "1 day streak"
    // sitting directly above "0/7 days logged" — the app's own two numbers contradicting
    // each other on the very first screen, and the streak (the retention mechanic) is the
    // one that loses credibility. Same bar renderProgress() already sets for its stats
    // grid: don't show it until there's a real logged day behind it.
    if (!s.count || !last7().some(dayLogged)) { pill.innerHTML = ''; return; }
    const best = s.best > s.count ? ` · ${wt('streak_best', 'best')} ${s.best}` : '';
    pill.innerHTML = `<span class="streakChip">${flameSvg}<b>${s.count}</b><span>${wt('streak_days', 'day streak')}${best}</span></span>`;
  }

  /* ------------------------- Today check-in (accountability) ------------------------- */
  const checkSvg = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M20 6L9 17l-5-5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const todayKey = () => new Date().toISOString().slice(0, 10);
  const last7 = () => { const o = []; for (let i = 6; i >= 0; i--) o.push(new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)); return o; };
  const dayLogged = (d) => { const l = state.log[d]; return !!(l && (l.energy || l.water || (l.meals && Object.values(l.meals).some(Boolean)))); };
  // bumpStreak() used to run on every boot() — meaning three days of just OPENING the app,
  // never logging anything, still said "3 days strong." A streak should be earned by
  // showing up for yourself, not by the app being open (designer pass, 31/ago). Idempotent
  // per day already (bumpStreak returns early once s.last===today), so calling it from every
  // setLog() is safe — it only actually advances the count the first time today has a real signal.
  // Local hour, not UTC — the whole point is "before 9am for THIS person" (decision_hlc_
  // brain_behavioral_system.md §4.5). Time is never backfillable, so this ships now even
  // though nothing reads it until the Personal Success Model (Phase 3) — every day it's
  // missing is a day of history that can never be recovered.
  function nowHM() { return new Date().toTimeString().slice(0, 5); }
  function setLog(patch) {
    const k = todayKey();
    const day = Object.assign({}, state.log[k], patch);
    const at = Object.assign({}, (state.log[k] && state.log[k].at) || {});
    // First touch only, per signal — never overwritten once set today (a re-check/uncheck of
    // the same meal later in the day shouldn't move its timestamp).
    if (!at.first) at.first = nowHM();
    if (patch.water != null && !at.water) at.water = nowHM();
    if (patch.energy != null && !at.energy) at.energy = nowHM();
    if (patch.meals != null && !at.meals) at.meals = nowHM();
    day.at = at;
    state.log[k] = day; store.log = state.log;
    if (dayLogged(k)) bumpStreak();
  }
  // "Fully" logged = every planned meal checked + energy set + at least 1 cup of water —
  // the bar for the day-complete celebration (separate from dayLogged's lighter "any signal" bar).
  function dayFullyLogged(d) {
    const l = state.log[d]; if (!l) return false;
    const day = (state.week && state.week.days) ? state.week.days[weekTodayIdx()] : null;
    const meals = day ? WEEK_SLOTS.filter((s) => day[s]) : [];
    const mealsDone = meals.length > 0 && meals.every((s) => l.meals && l.meals[s]);
    return mealsDone && !!l.energy && (l.water || 0) > 0;
  }
  function checkDayCelebration(wasFull) {
    const k = todayKey();
    if (wasFull || !dayFullyLogged(k)) return;
    const flag = 'hlc:daycel:' + k;
    try { if (localStorage.getItem(flag)) return; localStorage.setItem(flag, '1'); } catch (e) {}
    celebrate(wt('celebrate_day_h', 'Beautiful — today is fully logged.'), wt('celebrate_day_p', 'Every meal, your energy, your water. That consistency is what changes how you feel.'));
  }
  function checkStreakMilestone() {
    const s = store.streak; const MS = [3, 7, 14, 30, 60, 100, 200, 365];
    const hit = MS.filter((m) => s.count >= m).pop();
    if (!hit) return;
    const flag = 'hlc:streakcel:' + hit;
    try { if (localStorage.getItem(flag)) return; localStorage.setItem(flag, '1'); } catch (e) {}
    setTimeout(() => celebrate(hit + ' ' + wt('celebrate_streak_h', 'days strong.'), wt('celebrate_streak_p', "You're building a real rhythm — your body notices.")), 600);
  }
  // The counterpart to checkStreakMilestone: rewards SHOWING UP most days, not a perfect
  // unbroken chain. Someone who logs 4-5 days a week, every week, but never strings together
  // 7 in a row, deserves a "that counts" moment too — else the only signal they ever get is
  // silence (no celebration) or the flame pill quietly vanishing after a missed day.
  function checkWeekMomentum() {
    const days = last7();
    const n = days.filter(dayLogged).length;
    if (n < 4) return;
    const flag = 'hlc:weekcel:' + days[0] + ':' + n;
    try { if (localStorage.getItem(flag)) return; localStorage.setItem(flag, '1'); } catch (e) {}
    // Delayed past checkStreakMilestone's banner (600ms + 3.4s auto-hide) so a day that
    // triggers both never has the second celebrate() call clobber the first mid-display.
    setTimeout(() => celebrate(n + '/7 ' + wt('celebrate_week_h', 'days this week.'), wt('celebrate_week_p', 'Showing up most days beats a perfect streak — that’s what actually changes things.')), 4400);
  }
  function weightTrend() {
    const days = Object.keys(state.log).filter((d) => state.log[d] && state.log[d].weight != null).sort();
    const k = todayKey(); const todayW = (state.log[k] || {}).weight;
    if (todayW == null) return null;
    const prior = days.filter((d) => d < k).pop();
    if (!prior) return null;
    const d = todayW - state.log[prior].weight;
    if (Math.abs(d) < 0.1) return { dir: 'flat', delta: '0' };
    return { dir: d < 0 ? 'down' : 'up', delta: Math.abs(d).toFixed(1) };
  }
  function currentUnit() { return store.profile.unit || defaultUnit(); }
  function unitLabel() { return currentUnit() === 'kg' ? wt('unit_kg', 'kg') : wt('unit_lb', 'lb'); }
  // Switching the unit converts every logged weight in place (not just today's) so
  // weightTrend() and the protein target never mix lb and kg across days (the bug the
  // ADR names as blocking: a raw number with only a cosmetic unit label).
  function setWeightUnit(next) {
    const p = store.profile; const cur = p.unit || defaultUnit();
    if (cur === next) return;
    const log = state.log;
    Object.keys(log).forEach((d) => { if (log[d] && log[d].weight != null) log[d].weight = round1(convertWeight(log[d].weight, cur, next)); });
    store.log = log; state.log = log;
    p.unit = next; p.updatedAt = new Date().toISOString(); store.profile = p;
    renderToday(); renderProgress();
    toast(next === 'kg' ? wt('unit_switch_kg', 'Switched to kilograms.') : wt('unit_switch_lb', 'Switched to pounds.'));
  }
  // ---- Protein target (Fase 1, eixo C) — a suggested RANGE, never a single-number
  // prescription. Consumed is derived live from today's CHECKED meals (log.meals[s]) x
  // that recipe's macros.protein — nothing new is ever written to the log. Never sent to
  // coachContext() / the Coach LLM (decision_hlc_protein_claim_review L4): a deterministic
  // range applied uniformly is fine, a model speaking an individualized number is not.
  // Bands verified against primary sources (AND/DC/ACSM 2016 p.17: 1.2-2.0 g/kg for active
  // people; ISSN Jäger 2017: 1.4-2.0) — neither supports 2.2, so the athletic band caps at 2.0.
  function round5(n) { return Math.round(n / 5) * 5; }
  function proteinTarget() {
    const w = (state.log[todayKey()] || {}).weight;
    if (w == null) return null;
    const kg = currentUnit() === 'kg' ? w : w / LB_PER_KG;
    if (!kg || kg <= 0) return null;
    const athletic = isAthleticGoal();
    return { lo: round5(kg * (athletic ? 1.6 : 1.2)), hi: round5(kg * 2.0) };
  }
  function proteinConsumedToday() {
    const log = state.log[todayKey()] || {};
    const day = (state.week && state.week.days) ? state.week.days[weekTodayIdx()] : null;
    if (!day || !log.meals) return 0;
    return WEEK_SLOTS.reduce((sum, s) => {
      if (!day[s] || !log.meals[s]) return sum;
      const r = RECIPES.find((x) => x.id === day[s]);
      return sum + (r ? (parseInt(r.macros.protein) || 0) : 0);
    }, 0);
  }
  function renderProteinRow() {
    const target = proteinTarget();
    if (!target) {
      return `<div class="tRow tProteinRow"><div class="tProteinHead"><span class="tLabel">${wt('today_protein', 'Protein')}</span></div>
        <button class="tProteinCta" data-proteinfocus="1" type="button">${wt('today_protein_needweight', 'Add your weight to see your protein target')}</button></div>`;
    }
    const day = (state.week && state.week.days) ? state.week.days[weekTodayIdx()] : null;
    const consumed = proteinConsumedToday();
    // Never a fail/red state and never punitive — the bar caps its visual fill at 100% but
    // consumed can honestly exceed target.hi (recipes are real food, not a diet plan).
    const pct = day ? Math.max(4, Math.min(100, Math.round((consumed / Math.max(1, target.lo)) * 100))) : 0;
    const met = day && consumed >= target.lo;
    const buildNote = day ? '' : `<button class="tBuild" data-weekgen>${wt('today_noplan', 'Build your week to check off meals')}</button>`;
    return `<div class="tRow tProteinRow">
      <div class="tProteinHead"><span class="tLabel">${wt('today_protein', 'Protein')}</span><b class="tProteinNum">${consumed}g<span> today · about ${target.lo}–${target.hi}g</span></b></div>
      <div class="tProteinBar${met ? ' met' : ''}"><i style="width:${pct}%"></i></div>
      ${buildNote}
      <details class="tProteinDetails"><summary>${wt('today_protein_why', 'Why this range')}</summary>
        <p class="tProteinNote">${esc(wt('today_protein_disc', 'A general range, not a prescription. Based on published ranges from the Academy of Nutrition and Dietetics, Dietitians of Canada and the American College of Sports Medicine (1.2–2.0 g per kg of body weight per day for active people). Educational only — not medical or dietary advice. For a plan built for you, those same guidelines recommend a registered dietitian.'))}</p>
        <p class="tProteinNote">${esc(wt('today_protein_risk', "If you're pregnant, or living with kidney disease or another condition affecting protein needs, check with your provider before using this range."))}</p>
      </details>
    </div>`;
  }
  // ---- Cycle phase (eixo A) — a pure function of (today, start, length), never stored,
  // never predicted/alerted. Device-only source (store.cycle); see hard invariant re: never
  // sending this to coachContext()/api().
  function cyclePhase() {
    const c = store.cycle;
    if (!c || !c.enabled || !c.startISO) return null;
    const len = c.lenDays || 28;
    const start = new Date(c.startISO + 'T00:00:00');
    const today = new Date(todayKey() + 'T00:00:00');
    if (isNaN(start.getTime())) return null;
    const days = Math.floor((today - start) / 864e5);
    const d = ((days % len) + len) % len + 1;
    const half = Math.floor(len / 2);
    let phase;
    if (d <= 5) phase = 'menstrual';
    else if (d <= Math.max(6, half - 2)) phase = 'follicular';
    else if (d <= half + 2) phase = 'ovulatory';
    else phase = 'luteal';
    return { day: d, phase };
  }
  function cyclePhaseCopy(phase) {
    const map = {
      menstrual: ['cycle_phase_menstrual', 'Menstrual', 'cycle_tip_menstrual', 'Iron-rich foods and extra rest are traditionally favored in this phase.'],
      follicular: ['cycle_phase_follicular', 'Follicular', 'cycle_tip_follicular', 'Energy tends to build here — a great window to try something new.'],
      ovulatory: ['cycle_phase_ovulatory', 'Ovulatory', 'cycle_tip_ovulatory', 'Light, fresh meals often feel best around this phase.'],
      luteal: ['cycle_phase_luteal', 'Luteal', 'cycle_tip_luteal', 'Cravings can rise here — a protein-forward plate helps keep you steady.']
    };
    const [lk, lf, tk, tf] = map[phase] || map.luteal;
    return { label: wt(lk, lf), tip: wt(tk, tf) };
  }
  function renderCycleRow() {
    const ph = cyclePhase(); if (!ph) return '';
    const c = cyclePhaseCopy(ph.phase);
    // data-clarity-mask: Microsoft Clarity (index.html) session-records page TEXT by default
    // (decision_hlc_protein_claim_review L1) — without this attribute "Luteal · day 22" would
    // leave the device via a third-party script, which is exactly the "never leaves your
    // device" claim turned false. The attribute survives a future Clarity dashboard change.
    return `<div class="tRow tCycleRow" data-clarity-mask="True"><span class="cycleChip">${esc(c.label)} · ${wt('cycle_day', 'day')} ${ph.day}</span><p class="cycleTip">${esc(c.tip)}</p></div>`;
  }
  // ---- Condition tone (eixo B) — copy-only. Never filters recipes, never leaves the device.
  function calmNudge() {
    const items = (store.conditions.items || []).map((i) => i.id);
    if (!items.length) return null;
    if (items.includes('sleep_trouble')) return wt('calm_nudge_sleep', 'A magnesium-rich snack and a screen-free wind-down can ease into rest tonight.');
    if (items.includes('anxiety') || items.includes('burnout') || items.includes('low_mood')) return wt('calm_nudge_calm', 'A steady, protein-forward meal and a warm tea ritual can help take the edge off today.');
    return wt('calm_nudge_generic', "We've softened today's tone — go at your own pace.");
  }
  // One dial instead of a stacked form: the day's 3 loggable signals (meals/energy/water)
  // drive a single ring; only the first unanswered one shows controls, and answering it
  // auto-advances (renderToday() re-derives "current step" fresh from the log every call).
  // meals is ALWAYS one of the 3 steps, even with no week plan yet — it just can't be
  // "done" until one exists. Dropping it when there's no plan let the ring hit 2/2 and
  // claim the day was complete while quietly never asking what you actually ate. But it
  // also can't BLOCK the other two: `answerable` lets the focus-picker skip past it
  // instead of stranding someone who hasn't built a week on a step they can't finish.
  function todaySteps(log, meals) {
    return [
      { key: 'meals', done: meals.length > 0 && meals.every((s) => log.meals && log.meals[s]), answerable: meals.length > 0 },
      { key: 'energy', done: !!log.energy, answerable: true },
      { key: 'water', done: (log.water || 0) > 0, answerable: true }
    ];
  }
  function renderToday() {
    const card = el('todayCard'); if (!card) return;
    const k = todayKey(); const log = state.log[k] || {};
    const day = (state.week && state.week.days) ? state.week.days[weekTodayIdx()] : null;
    const meals = day ? WEEK_SLOTS.filter((s) => day[s]) : [];
    const mealRow = meals.map((s) => { const on = log.meals && log.meals[s]; return `<button class="tChip${on ? ' on' : ''}" data-tmeal="${s}">${checkSvg}<span>${wt('dp_' + s, s)}</span></button>`; }).join('');
    const energies = [['low', wt('energy_low', 'Low')], ['ok', wt('energy_ok', 'OK')], ['great', wt('energy_great', 'Great')]];
    const eRow = energies.map(([v, l]) => `<button class="tEnergy${log.energy === v ? ' on' : ''}" data-tenergy="${v}">${esc(l)}</button>`).join('');
    const water = log.water || 0;
    const waterRow = `<div class="tWater"><button data-twater="-1" aria-label="less">−</button><b>${water} ${wt('today_cups', 'cups')}</b><button data-twater="1" aria-label="more">+</button></div>`;
    const trend = weightTrend();
    const weightRow = `<div class="tRow tWeightRow"><span class="tLabel">${wt('today_weight', 'Weight')}</span><div class="tWeight"><input type="number" inputmode="decimal" id="tWeightIn" value="${log.weight != null ? log.weight : ''}" placeholder="—"/><button class="tUnit" data-tunit="1" type="button">${unitLabel()}</button>${trend ? `<span class="tTrend ${trend.dir}">${trend.dir === 'down' ? '▾' : trend.dir === 'up' ? '▴' : '•'} ${trend.delta}</span>` : ''}</div></div>`;
    const noplanNote = meals.length ? '' : `<button class="tBuild" data-weekgen>${wt('today_noplan', 'Build your week to check off meals')}</button>`;

    const strip = last7().map((d) => `<span class="tDot${dayLogged(d) ? ' on' : ''}${d === k ? ' today' : ''}"></span>`).join('');
    const streakDays = last7().filter(dayLogged).length;

    // The ring is a STATUS, never a gate — Julia: "gosto do app como era clean, fácil, e
    // útil... agora não está tão útil". Stepping through one signal at a time (v86) traded
    // directness for delight; every row stays visible and tappable in any order, like before,
    // and the ring just shows the same satisfying fill + celebration on top of that.
    const steps = todaySteps(log, meals);
    const total = steps.length, doneN = steps.filter((s) => s.done).length;
    const complete = doneN === total;
    const R = 40, C = 2 * Math.PI * R;
    const offset = (C * (1 - (total ? doneN / total : 0))).toFixed(1);
    const ring = `<div class="todayRing${complete ? ' done' : ''}">
      <svg viewBox="0 0 92 92" width="88" height="88">
        <defs><linearGradient id="ringGrad" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#6ee7b7"/><stop offset="1" stop-color="#d8b46a"/></linearGradient></defs>
        <circle class="ringTrack" cx="46" cy="46" r="${R}"/>
        <circle class="ringFill" cx="46" cy="46" r="${R}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${offset}"/>
      </svg>
      <span class="ringCenter">${complete ? checkSvg : `${doneN}/${total}`}</span>
    </div>`;
    const calm = calmMode();
    const ringCaption = complete ? wt('today_ring_done_h', "You're all set for today") : (calm ? wt('today_ring_caption_calm', 'No rush today — log what feels right.') : wt('today_ring_caption', "Log your day, in any order"));
    const nudge = !complete ? calmNudge() : null;

    card.innerHTML = `<div class="todayHead"><div class="eyebrow">${wt('today_h', 'Today')}</div><span class="todayCount">${streakDays}/7 ${wt('today_days', 'days logged')}</span></div>
      <div class="tStrip">${strip}</div>
      <div class="ringWrap">${ring}<div class="ringBody" data-clarity-mask="True"><b>${esc(ringCaption)}</b>${nudge ? `<p class="calmNudge">${esc(nudge)}</p>` : ''}</div></div>
      ${renderCycleRow()}
      <div class="tRow"><span class="tLabel">${wt('today_meals', 'Meals')}</span><div class="tChips">${mealRow || noplanNote}</div></div>
      <div class="tRow"><span class="tLabel">${wt('today_energy', 'Energy')}</span><div class="tChips">${eRow}</div></div>
      <div class="tRow"><span class="tLabel">${wt('today_water', 'Water')}</span>${waterRow}</div>
      ${weightRow}
      ${renderProteinRow()}`;
    // Keep "Get started" in sync — it reads dayLogged()/state.week, both of which just
    // changed here; without this it silently sat stale until an unrelated full render()
    // happened to fire, showing an empty circle for a step the person already completed.
    renderStarted();
  }

  /* ---- Today hero: real food photography up top — tuned to goals when known, ---- */
  /* otherwise a daily rotating pick. The first thing a visitor sees should look delicious. */
  function featuredRecipe() {
    const rg = tunedGoals();
    const withPhoto = (r) => (r.daypart || '') !== 'dessert' && r.image;
    let pool = RECIPES.filter((r) => withPhoto(r) && rg.length && (r.goals || []).some((g) => rg.includes(g)));
    if (!pool.length) pool = RECIPES.filter(withPhoto);
    if (!pool.length) return null;
    const dayIdx = Math.floor(Date.now() / 86400000);
    return L(pool[dayIdx % pool.length]);
  }
  function renderTodayHero() {
    const host = el('todayHero'); if (!host) return;
    const r = featuredRecipe();
    if (!r) { host.innerHTML = ''; return; }
    const tuned = tunedGoals().length > 0;
    const eyebrow = tuned ? wt('today_hero_tuned', 'Tuned to your goals') : wt('today_hero_pick', "Today's pick");
    host.innerHTML = `<button class="todayHero" data-open="${r.id}">
      <img src="${r.image}" alt="" loading="eager" onerror="this.closest('.todayHero').classList.add('noimg');this.remove()">
      <div class="thGrad"></div>
      <div class="thBody"><span class="thEyebrow">${esc(eyebrow)}</span><b class="thTitle">${esc(r.title)}</b>
        <span class="thMeta">${r.macros.kcal} kcal · ${esc((r.goals || []).slice(0, 2).join(' · '))}</span></div>
      <span class="thGo">${wt('today_hero_cta', 'Cook this')} →</span>
    </button>`;
  }
  /* ---- Activation: guide the first session to a win (build week · log · coach) ---- */
  function renderStarted() {
    const card = el('startedCard'); if (!card) return;
    if (localStorage.getItem('hlc:started')) { card.innerHTML = ''; return; }
    const s1 = !!state.week, s2 = dayLogged(todayKey()), s3 = !!localStorage.getItem('hlc:coachused');
    if (s1 && s2 && s3) {
      try { localStorage.setItem('hlc:started', '1'); } catch (e) {}
      card.innerHTML = '';
      if (!window.__hlcCelebrated) { window.__hlcCelebrated = 1; celebrate(wt('start_done_h', "You're all set."), wt('start_done', 'A beautiful start — your week, your rhythm, your Coach, all in motion.')); }
      return;
    }
    const row = (on, key, fb, step) => `<button class="startRow${on ? ' on' : ''}" data-startstep="${step}"><span class="startCheck">${on ? checkSvg : ''}</span><span class="startTxt">${wt(key, fb)}</span>${on ? '' : '<span class="startGo">›</span>'}</button>`;
    card.innerHTML = `<div class="startHead"><div class="eyebrow">${wt('start_h', 'Get started')}</div><button class="startSkip" data-startskip>${wt('start_skip', 'Skip')}</button></div>
      ${row(s1, 'start_week', 'Build your week', 'week')}
      ${row(s2, 'start_log', 'Log your first day', 'log')}
      ${row(s3, 'start_coach', 'Ask your Coach anything', 'coach')}`;
  }
  // ---- Weekly Reflection (ADR §2 #7) — zero new data: planned = state.week.days[i][slot]
  // (the plan is a reusable weekday template, not a calendar date — map each real date in the
  // last 7 days to its weekday slot), completed = state.log[d].meals[slot]. The timing
  // observation ("planned before 4pm") only ever appears when THIS week's real at.plan data
  // supports it (>=2 samples on each side AND a real gap) — otherwise it's the plain honest
  // count, nothing fabricated (ADR §4.2/§10.4).
  function weekdayIdxOf(dateStr) { const dt = new Date(dateStr + 'T00:00:00'); return (dt.getDay() + 6) % 7; }
  function weeklyReflection() {
    if (!state.week || !state.week.days) return null;
    let planned = 0, completed = 0;
    const before = [], after = [];
    last7().forEach((d) => {
      const day = state.week.days[weekdayIdxOf(d)] || {};
      const slots = WEEK_SLOTS.filter((sl) => day[sl]);
      if (!slots.length) return;
      const log = state.log[d] || {};
      const doneSlots = slots.filter((sl) => log.meals && log.meals[sl]);
      planned += slots.length; completed += doneSlots.length;
      const at = log.at || {};
      if (at.plan) {
        const hour = parseInt(String(at.plan).slice(0, 2), 10);
        if (!isNaN(hour)) (hour < 16 ? before : after).push(doneSlots.length === slots.length);
      }
    });
    const result = { planned, completed };
    if (before.length >= 2 && after.length >= 2) {
      const beforeHit = before.filter(Boolean).length, afterHit = after.filter(Boolean).length;
      const beforePct = Math.round((beforeHit / before.length) * 100), afterPct = Math.round((afterHit / after.length) * 100);
      if (Math.abs(beforePct - afterPct) >= 20) result.timing = { beforeN: before.length, beforeHit, afterN: after.length, afterHit };
    }
    return result;
  }
  // ---- Personal Success Model (ADR §4, Phase 3) — five FIXED 2x2 contingency-table
  // hypotheses over state.log[d].at, never machine learning: on <=180 device-local day
  // records a model that can't show its own math can't be said out loud to a person (§4.1).
  // Speaks ONLY about logged BEHAVIOR — timing, rhythm, tap order — never nutrition, and
  // NEVER store.cycle/store.conditions, not even indirectly (§6.2: correlating behavior
  // against reproductive/mental-health signals produces a health inference — the exact
  // FDA general-wellness / WA MHMDA line this app stays out of). The hypothesis list is
  // closed and named on purpose (ADR invariant #4) — don't add a 6th without re-reading §6
  // first, same doctrine as CONDITIONS above (app.js ~L115).
  //
  // "Day complete" for a HISTORICAL date can't reuse dayFullyLogged() — that function reads
  // state.week.days[weekTodayIdx()], i.e. TODAY's meal-slot template, which silently answers
  // for the wrong day on any date that isn't today (state.week is a reusable weekday
  // template that Reshuffle overwrites in place — ADR §0.5 — so a past date's real plan
  // isn't recoverable). dayFullyLogged() has exactly 3 call sites, all todayKey() (verified
  // via grep) — this must stay a 4th, separate function, never a 4th call to that one.
  // psmDayComplete() is deliberately plan-agnostic: did the person engage across all 3
  // signal TYPES that day (>=1 meal checked, energy set, water logged) — not how many of
  // that day's specific planned slots got done, which historical dates can't answer.
  function psmDayComplete(d) {
    const l = state.log[d]; if (!l) return false;
    return !!l.energy && (l.water || 0) > 0 && !!(l.meals && Object.values(l.meals).some(Boolean));
  }
  // 'HH:MM' -> hour int, or null. Never coerce a missing timestamp to 0 — "unknown" stays
  // unknown (ADR §4.5): every device has months of log history with no `at` field at all,
  // and reading that as midnight would manufacture an entirely fake pattern.
  function psmHour(hm) { if (!hm) return null; const h = parseInt(String(hm).slice(0, 2), 10); return isNaN(h) ? null : h; }
  // UTC day-key arithmetic, matching todayKey()'s own UTC-derived date keys (isoWeekOf()
  // above uses the same 'T00:00:00Z' convention for the same reason — parsing a date key as
  // LOCAL midnight can shift the calendar day under a positive UTC offset).
  function psmShiftDate(d, delta) { const dt = new Date(d + 'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate() + delta); return dt.toISOString().slice(0, 10); }
  const BRAIN_H = [
    // H1 — planned ahead: the week/plan touched (stampPlanTime) the day before vs touched
    // that same day. This is the ADR's own worked example: "9 days planned the night
    // before, finished 8; 11 left for the same day, 3."
    {
      id: 'plan-ahead', key: 'psm_h1', fallback: 'In the {nA} days you set up your plan the day before, you finished {hitA} of them. In the {nB} you set it up that same day, you finished {hitB}.',
      classify: () => {
        let nA = 0, hitA = 0, nB = 0, hitB = 0;
        Object.keys(state.log).forEach((d) => {
          const prevAt = ((state.log[psmShiftDate(d, -1)] || {}).at) || {};
          const curAt = ((state.log[d] || {}).at) || {};
          const ahead = !!prevAt.plan, sameDay = !!curAt.plan;
          if (ahead && !sameDay) { nA++; if (psmDayComplete(d)) hitA++; }
          else if (sameDay && !ahead) { nB++; if (psmDayComplete(d)) hitB++; }
        });
        return { nA, hitA, nB, hitB };
      }
    },
    // H2 — logged early: first touch of the day before 10am vs at/after.
    {
      id: 'log-early', key: 'psm_h2', fallback: 'In the {nA} days you opened HLC before 10am, you finished {hitA} of them. In the {nB} after 10am, you finished {hitB}.',
      classify: () => {
        let nA = 0, hitA = 0, nB = 0, hitB = 0;
        Object.keys(state.log).forEach((d) => {
          const h = psmHour(((state.log[d] || {}).at || {}).first);
          if (h == null) return;
          if (h < 10) { nA++; if (psmDayComplete(d)) hitA++; } else { nB++; if (psmDayComplete(d)) hitB++; }
        });
        return { nA, hitA, nB, hitB };
      }
    },
    // H3 — night prep: any touch at/after 8pm the PRIOR day vs not; outcome is the NEXT day.
    // Requires the prior day to carry at least one `at` timestamp to be classifiable at
    // all — a day with zero `at` fields is unknown, not "no late touch" (§4.5).
    {
      id: 'night-prep', key: 'psm_h3', fallback: "In the {nA} days you opened HLC after 8pm, the next day you finished {hitA} of them. In the {nB} you didn't, the next day you finished {hitB}.",
      classify: () => {
        let nA = 0, hitA = 0, nB = 0, hitB = 0;
        Object.keys(state.log).forEach((p) => {
          const at = (state.log[p] || {}).at || {};
          const hours = ['first', 'water', 'energy', 'meals', 'plan'].map((k) => psmHour(at[k])).filter((h) => h != null);
          if (!hours.length) return;
          const next = psmShiftDate(p, 1);
          if (hours.some((h) => h >= 20)) { nA++; if (psmDayComplete(next)) hitA++; }
          else { nB++; if (psmDayComplete(next)) hitB++; }
        });
        return { nA, hitA, nB, hitB };
      }
    },
    // H4 — week rhythm: weekday vs weekend. The one hypothesis that needs no `at` data at
    // all, so it can see every logged day, including history from before the Fase 1 `at`
    // gravador shipped.
    {
      id: 'week-rhythm', key: 'psm_h4', fallback: 'Of your {nA} weekdays logged, you finished {hitA}. Of your {nB} weekend days, you finished {hitB}.',
      classify: () => {
        let nA = 0, hitA = 0, nB = 0, hitB = 0;
        Object.keys(state.log).forEach((d) => {
          if (!dayLogged(d)) return;
          if (weekdayIdxOf(d) < 5) { nA++; if (psmDayComplete(d)) hitA++; } else { nB++; if (psmDayComplete(d)) hitB++; }
        });
        return { nA, hitA, nB, hitB };
      }
    },
    // H5 — water first: at.water before at.meals, compared as zero-padded 'HH:MM' STRINGS
    // (chronologically sortable as text) rather than hour-only — an hour-only compare would
    // misclassify a same-hour pair, e.g. water 08:10 vs meals 08:50.
    {
      id: 'water-first', key: 'psm_h5', fallback: 'In the {nA} days you logged water before meals, you finished {hitA} of them. In the {nB} you logged meals first, you finished {hitB}.',
      classify: () => {
        let nA = 0, hitA = 0, nB = 0, hitB = 0;
        Object.keys(state.log).forEach((d) => {
          const at = (state.log[d] || {}).at || {};
          if (!at.water || !at.meals) return;
          if (at.water < at.meals) { nA++; if (psmDayComplete(d)) hitA++; } else { nB++; if (psmDayComplete(d)) hitB++; }
        });
        return { nA, hitA, nB, hitB };
      }
    }
  ];
  // Gates are NOT negotiable (ADR §4.1): >=21 total logged days before ANY hypothesis even
  // runs (one global gate, not per-hypothesis), >=8 logged days in EACH compared group,
  // >=20 percentage-point gap to ever surface. Below any of these the engine returns
  // nothing — silently; that silence is the default behavior, not an error/fallback state.
  function computePSM() {
    if (Object.keys(state.log).filter(dayLogged).length < 21) return null;
    let best = null;
    BRAIN_H.forEach((h) => {
      const { nA, hitA, nB, hitB } = h.classify();
      if (nA < 8 || nB < 8) return;
      const pctA = Math.round((hitA / nA) * 100), pctB = Math.round((hitB / nB) * 100);
      const lift = Math.abs(pctA - pctB);
      if (lift < 20) return;
      if (!best || lift > best.lift) best = { id: h.id, nA, hitA, nB, hitB, lift };
    });
    return best;
  }
  // Public surface. Recomputed at most once a week (ADR §4.1: "recomputado semanalmente,
  // nao a cada render") — computePSM(), including the global 21-day gate INSIDE it, only
  // ever runs when the cache is missing or >=7 days stale; staleness is the only thing that
  // decides when to re-evaluate, full stop. (A prior version also re-checked the global gate
  // live on every call "for freshness" — that was redundant AND a bug: it re-scanned
  // state.log on every single render regardless of cache state, the exact per-render cost
  // this caching exists to avoid, and it could invalidate a just-cached claim if state.log
  // ever looked momentarily different. A cache that's never been populated is always
  // stale — cache.computedAt stays unset until the first successful compute — so crossing
  // the 21-day threshold still surfaces on the very next render with no extra check needed.)
  // The honesty rule (ADR §4.2), which is also the "wow": a pattern claim NEVER appears
  // without its real counts alongside it, built here via the exact {nA}/{hitA}/{nB}/{hitB}
  // this device actually measured — same replace-chain idiom weeklyReflection() already
  // uses for `reflect_pattern` above, so translators/wt() work identically for both.
  function personalSuccessModel() {
    const today = todayKey();
    const cache = store.brain || {};
    const stale = !cache.computedAt || Math.round((new Date(today) - new Date(cache.computedAt)) / 864e5) >= 7;
    let best = cache.best;
    if (stale) { best = computePSM(); store.brain = Object.assign({}, cache, { best, computedAt: today }); }
    if (!best) return null;
    const h = BRAIN_H.find((x) => x.id === best.id); if (!h) return null;
    const text = wt(h.key, h.fallback).replace('{nA}', best.nA).replace('{hitA}', best.hitA).replace('{nB}', best.nB).replace('{hitB}', best.hitB);
    return { id: best.id, text };
  }
  /* ---- Progress: the visible reward (streak, days, weight trend) ---- */
  function renderProgress() {
    const card = el('progressCard'); if (!card) return;
    const s = store.streak;
    const logDays = Object.keys(state.log).filter(dayLogged);
    const wDays = Object.keys(state.log).filter((d) => state.log[d] && state.log[d].weight != null).sort();
    // A brand-new visit trivially bumps the streak to 1 — wait for ≥2 REAL logged days
    // before showing a stats grid, so "You" doesn't open on three near-empty numbers.
    if (logDays.length < 2) { card.innerHTML = ''; return; }
    let spark = '';
    if (wDays.length >= 2) {
      const ws = wDays.map((d) => state.log[d].weight);
      const min = Math.min(...ws), max = Math.max(...ws), range = (max - min) || 1;
      const pts = ws.map((w, i) => `${(i / (ws.length - 1) * 100).toFixed(1)},${(27 - (w - min) / range * 22).toFixed(1)}`).join(' ');
      spark = `<div class="progWeight"><div class="progWLabel"><span>${wt('prog_weight', 'Weight')}</span><b>${ws[ws.length - 1]} ${unitLabel()}</b></div><svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none"><polyline points="${pts}"/></svg></div>`;
    }
    const refl = weeklyReflection();
    let reflHtml = '';
    if (refl && refl.planned) {
      const pattern = refl.timing ? `<p class="weekReflectPattern">${esc(wt('reflect_pattern', 'In the {bn} days you planned before 4pm, you completed {bh} of them. In the {an} you planned later, you completed {ah} of them.').replace('{bn}', refl.timing.beforeN).replace('{bh}', refl.timing.beforeHit).replace('{an}', refl.timing.afterN).replace('{ah}', refl.timing.afterHit))}</p>` : '';
      // Identity-reinforcement (this build's item 5) — only when there's real completion behind
      // it this week; an empty week doesn't earn "consistency compounds".
      const identity = refl.completed > 0 ? `<p class="weekReflectPattern">${esc(wt('reflect_identity', "Consistency compounds — this is what's building your rhythm."))}</p>` : '';
      reflHtml = `<div class="weekReflect" data-clarity-mask="True"><div class="sec-h">${wt('reflect_h', 'This week')}</div><p class="weekReflectP">${esc(wt('reflect_body', 'You planned {p} meals, completed {c}.').replace('{p}', refl.planned).replace('{c}', refl.completed))}</p>${pattern}${identity}</div>`;
    }
    // Personal Success Model (ADR §4, Phase 3) — an all-time pattern across every logged
    // day, distinct from weeklyReflection()'s own this-week-only timing observation above
    // (different window, different gate, can coexist without contradicting it). Silent by
    // default: personalSuccessModel() already returns null under any of the hard gates, so
    // psmHtml is simply '' until real signal exists — never a "still learning" placeholder.
    const psm = personalSuccessModel();
    const psmHtml = psm ? `<div class="weekReflect" data-clarity-mask="True"><div class="sec-h">${wt('psm_h', "What we've noticed")}</div><p class="weekReflectPattern">${esc(psm.text)}</p></div>` : '';
    if (psm) {
      // Anonymous-aggregate only (ADR §6.4) — a static category, never the computed lift/
      // percentage tied to this one person. Deduped to once/day like the celebration flags below.
      const flag = 'hlc:psmseen:' + todayKey();
      try { if (!localStorage.getItem(flag)) { localStorage.setItem(flag, '1'); logSignal('brain', 'psm-shown'); } } catch (e) {}
    }
    card.innerHTML = `<div class="sec-h">${wt('prog_h', 'Your progress')}</div>
      <div class="progGrid">
        <div class="progStat"><b>${s.count}</b><span>${wt('streak_days', 'day streak')}</span></div>
        <div class="progStat"><b>${s.best || s.count}</b><span>${wt('prog_best', 'best')}</span></div>
        <div class="progStat"><b>${logDays.length}</b><span>${wt('prog_logged', 'days logged')}</span></div>
      </div>${spark}${reflHtml}${psmHtml}`;
  }

  function renderTodayCoach() {
    const box = el('todayCoach'); if (!box) return;
    const ins = coachInsight();
    // Silence Mode (ADR §3): a real, warm "nothing needs you today" state — distinct from the
    // generic Coach-advertising filler below, which is now only for the genuinely fresh/empty
    // state (never a stand-in for silence). No action CTA on purpose; just a quiet, discreet
    // link, never a request.
    if (ins && ins.kind === 'silent') {
      box.innerHTML = `<div class="todaySilent" data-clarity-mask="True"><p>${esc(ins.lead)} ${esc(ins.why)}</p><button class="tsLink" data-tab="coach" type="button">${wt('today_coach_cta', 'Ask your Coach')} ›</button></div>`;
      return;
    }
    const lead = ins ? ins.lead : (calmMode() ? wt('today_coach_generic_calm', "Whatever today brings, we're here — ask your Coach for something gentle and nourishing.") : wt('today_coach_generic', 'Bloated, low on energy, or craving something? Ask your Coach — it knows your plan and your day.'));
    const why = ins ? ins.why : '';
    box.innerHTML = `<button class="todayCoachCard" data-tab="coach"><div class="tccHead">${ONB_COACH}<span>${wt('coach_ins_h', 'A note from your Coach')}</span></div><p class="insP"><b class="insLead">${esc(lead)}</b>${why ? '<span class="insWhy">' + esc(why) + '</span>' : ''}</p><span class="tccGo">${wt('today_coach_cta', 'Ask your Coach')} ›</span></button>`;
  }

  function renderProtocols() {
    const P = PROGRAMS;
    const owned = hasBundle();
    el('protocolGate').innerHTML = `
      <article class="bundleCard">
        <img class="bundleImg" src="/assets/hlc/oats.png" alt=""/>
        <div class="bundleBody">
          <div class="eyebrow">Complete bundle${owned ? ' · yours' : ''}</div>
          <h3 class="serifTitle">30-Day Gut Transformation</h3>
          <p>The complete 30-day functional gut protocol — plus all 4 FullScript supplement protocols below.</p>
          ${owned
            ? `<button class="btn em" data-dl="gut-transformation::30-Day Gut Transformation">Download the bundle (PDF)</button>`
            : `<div class="prodPrice">$${P.bundle.price}<span>one-time</span></div><button class="btn fill" data-buy="${P.bundle.code}">Buy the bundle — $${P.bundle.price}</button>`}
        </div>
      </article>
      ${owned ? '' : `<div class="orsep"><span>or start free</span></div>
      <article class="freeCard">
        <div class="eyebrow">Free · start here</div>
        <h3 class="serifTitle">5-Day Gut Reset</h3>
        <p>A functional 5-day reset to end bloating and rebuild energy — yours free.</p>
        <a class="btn em" href="${P.free.pdf}" target="_blank" rel="noopener" download>Download free (PDF)</a>
      </article>`}
      <div class="sec-h">${owned ? 'Your 4 protocols' : 'The 4 protocols inside'}</div>
      <div class="protoList">${P.protocols.map((p, i) => `
        <div class="protoRow">
          <span class="protoNum">${String(i + 1).padStart(2, '0')}</span>
          <div class="protoInfo"><b>${esc(p.title)}</b><small>${esc(p.benefit)}</small></div>
          ${owned ? `<button class="protoDl" data-dl="${p.file}::${esc(p.title)}">Download</button>` : `<span class="protoIn">${lockSvg}</span>`}
        </div>`).join('')}</div>
      ${owned ? '' : `<div class="orsep"><span>or get everything with the Club</span></div>
      <div class="paywall">
        <div class="eyebrow">HLC Club membership</div>
        <h3>All protocols, 18 recipes, Clean Check & meal planning.</h3>
        <p>New functional recipes every week. Cancel anytime.</p>
        <div class="plans">
          <button class="plan" data-plan="monthly"><b>$9<span>/mo</span></b><small>Monthly</small></button>
          <button class="plan best" data-plan="annual"><span class="save">Best value</span><b>$69<span>/yr</span></b><small>2 months free</small></button>
        </div>
        <p class="fineprint">Secure checkout by Stripe · educational content, not medical advice.</p>
      </div>`}`;
  }
  function renderProtocolDays() {
    el('protocolDays').innerHTML = PROTOCOL.map((d, i) => {
      const n = String(i + 1).padStart(2, '0');
      const recipes = d.recipes.map((id) => RECIPES.find((r) => r.id === id)).filter(Boolean);
      return `<article class="pday"><div class="pdayHead"><b>${n}</b><div><div class="eyebrow">${esc(d.focus)}</div><strong>${esc(d.title)}</strong></div></div>
        <p class="pdayHabit">${esc(d.habit)}</p>
        <div class="pdayRecipes">${recipes.map((r) => `<button class="pr" data-open="${r.id}"><img src="${r.image}" alt=""/><span>${esc(r.title)}</span><em>${r.macros.kcal} kcal</em></button>`).join('')}</div>
        <div class="pdayTea">Tea ritual · ${esc(d.tea)}</div></article>`;
    }).join('');
  }
  function renderTeas() {
    const tcmClass = (t) => t === 'Warming' ? 'warm' : t === 'Cooling' ? 'cool' : 'neutral';
    el('teaList').innerHTML = TEAS.map((t) => `<article class="tea">
      <div class="teaTop"><b>${esc(t.title)}</b><span class="tcm ${tcmClass(t.tcm)}">${esc(t.tcm)}</span></div>
      <div class="teaFor">${t.for.map((f) => `<span>${esc(f)}</span>`).join('')}</div>
      <p class="teaWhy">${esc(t.why)}</p>
      <div class="teaMeta"><span><b>Brew</b> ${esc(t.ingredients)}</span><span><b>Steep</b> ${esc(t.steep)}</span></div>
    </article>`).join('');
  }
  /* ------------------------------- AI Coach -------------------------------- */
  // The flagship companion. Talks to the LIVE worker POST /api/coach (auth required):
  //   body {messages:[{role,content}]} -> {ok, reply, suggest:[keyword,...max 3]}.
  // We map each `suggest` keyword to a REAL in-app recipe/tea so the reply is actionable.
  const FREE_COACH_PER_DAY = 5;   // signed-in, non-member
  const FREE_COACH_GUEST = 2;     // a taste before creating an account (value before the wall)
  const coachLimit = () => (loggedIn() ? FREE_COACH_PER_DAY : FREE_COACH_GUEST);
  const coachKey = () => 'hlc:coachfree:' + new Date().toISOString().slice(0, 10);
  const coachFreeUsed = () => +(localStorage.getItem(coachKey()) || 0);
  const coachFreeLeft = () => Math.max(0, coachLimit() - coachFreeUsed());
  const bumpCoachFree = () => localStorage.setItem(coachKey(), coachFreeUsed() + 1);
  const COACH_CHIPS = [
    ['coach_chip_bloat', 'Why am I bloated?'], ['coach_chip_dessert', 'Dairy-free dessert'], ['coach_chip_energy', 'More energy'],
    ['coach_chip_eat_today', 'What should I eat today?'], ['coach_chip_cravings', 'Sweet cravings'], ['coach_chip_sleep', 'Better sleep']
  ];
  // Classify a message into a NON-PII topic keyword for the anonymous intelligence signal.
  const COACH_TOPICS = [
    [/bloat|gas|distend/, 'bloating'], [/energy|tired|fatigue|crash|sluggish|afternoon/, 'energy'],
    [/sleep|insomnia|rest|wind.?down/, 'sleep'], [/crav|sweet|sugar|dessert|chocolate/, 'cravings'],
    [/gut|digest|stomach|ibs|constipat|reflux/, 'digestion'], [/inflam|joint|pain|stiff|ache|puffy/, 'inflammation'],
    [/weight|fat loss|slim|glp|satiety|appetite/, 'weight'], [/dairy|lactose/, 'dairy-free'],
    [/hormon|pms|cycle|menopaus|pcos|estrogen/, 'hormones'], [/stress|anxi|mood|calm|cortisol/, 'stress'],
    [/skin|acne|hair|nail/, 'skin'], [/breakfast|lunch|dinner|snack|meal|recipe|cook|eat today/, 'meal-ideas']
  ];
  function coachTopic(text) {
    const s = String(text || '').toLowerCase();
    for (const [re, cat] of COACH_TOPICS) if (re.test(s)) return cat;
    return 'general';
  }
  const teaSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 10h11a3 3 0 010 6h-1M5 10v5a4 4 0 004 4h2a4 4 0 004-4M8 4v2M11 4v2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // Map a coach suggestion keyword -> a real recipe or tea already in the app (always resolves).
  // ---- Brain: rule registry + arbiter (Phase 1 — decision_hlc_brain_behavioral_system.md §1) ----
  // Same INSIGHT shape as before ({lead, why, suggest}, now also kind:'silent' for Silence Mode),
  // consumed by exactly 2 call sites (renderTodayCoach, renderCoach — grep "coachInsight()" in
  // app.js before ever changing this shape; that sweep is the ADR's invariant #1). Each rule is
  // {id, priority, match(ctx), build(ctx)}; the arbiter takes the highest-priority MATCHING rule.
  // Priority bands (ADR §1): 90 recover · 70 risk · 50 nudge · 30 pattern · 20 reflect · 10 praise
  // · 0 silent. The 4 rules below are the EXISTING conditions (Oura/low-energy/low-water/streak
  // praise), migrated unchanged in behavior — verified scenario-by-scenario before anything new
  // was added (see the report for this build; the priorities preserve the original if-else order).
  const BRAIN_RULES = [
    {
      id: 'oura-sleep', priority: 75, // freshest, most relevant signal when Oura is connected
      match: (ctx) => ctx.oura && ctx.oura.sleep && typeof ctx.oura.sleep.score === 'number' && ctx.oura.sleep.score < 70,
      build: () => {
        const pool = RECIPES.filter((r) => r.daypart === 'breakfast' && (r.goals || []).includes('Energy'));
        return { lead: wt('coach_ins_sleep_lead', 'Go gentle and steady today — your sleep dipped.'), why: wt('coach_ins_sleep', "Short sleep nudges up cortisol, your body's built-in alarm hormone, along with your hunger signals, so quick-sugar cravings hit by afternoon. A protein-forward breakfast steadies your blood sugar and softens that crash."), suggest: pool.slice(0, 3).map((r) => r.id) };
      }
    },
    {
      id: 'low-energy', priority: 70,
      match: (ctx) => ctx.lowE >= 2,
      build: () => {
        let pool = RECIPES.filter((r) => r.daypart === 'breakfast' && ((r.goals || []).includes('Energy') || (r.goals || []).includes('Protein')));
        if (pool.length < 2) pool = RECIPES.filter((r) => (r.daypart || '') !== 'dessert' && (r.goals || []).includes('Protein'));
        return { lead: wt('coach_ins_energy_lead', 'Anchor your morning with protein.'), why: wt('coach_ins_energy', "A couple of low-energy days lately. Protein plus steadier carbs at breakfast keeps your blood-sugar curve slower and flatter — fewer spikes, fewer crashes, more even energy — so your morning holds. Here are a couple from your kitchen."), suggest: pool.slice(0, 3).map((r) => r.id) };
      }
    },
    {
      id: 'low-water', priority: 50,
      match: (ctx) => ctx.logs.length && ctx.todayWater < 3,
      build: () => ({ lead: wt('coach_ins_water_lead', 'Have a glass of water.'), why: wt('coach_ins_water', "You're a little under today — and even mild dehydration reads to your brain as tiredness and hunger, so a glass now can quiet cravings and ease the afternoon dip."), suggest: [] })
    },
    {
      id: 'streak-praise', priority: 10,
      match: (ctx) => ctx.streakCount >= 3,
      build: (ctx) => ({ lead: `${ctx.streakCount} ${wt('coach_ins_streak_lead', 'days in a row — lovely consistency.')}`, why: wt('coach_ins_streak_why', 'Want ideas to keep it feeling fresh?'), suggest: [] })
    }
  ];
  function coachInsightCtx() {
    const logs = last7().slice(-3).map((d) => state.log[d]).filter(Boolean);
    const todayLog = state.log[todayKey()] || {};
    return { oura: state.oura, logs, lowE: logs.filter((l) => l.energy === 'low').length, todayWater: todayLog.water || 0, streakCount: store.streak.count };
  }
  // Silence is an AFFIRMATION, never the mere absence of a matching rule (ADR §3) — if "nothing
  // matched" alone meant silence, a broken/misfiring rule would read exactly like a healthy day
  // and nobody would notice. All 4 conditions below must hold; "no rule >=50 fired" is already
  // guaranteed by the caller (this is only reached once every BRAIN_RULES candidate lost).
  function silenceEligible(ctx) {
    if (!dayLogged(todayKey())) return false; // nothing to affirm yet — stays the generic cold-start copy
    if (last7().filter(dayLogged).length < 4) return false;
    if (ctx.todayWater < 3) return false;
    if (last7().slice(-3).some((d) => (state.log[d] || {}).energy === 'low')) return false;
    return true;
  }
  // Proactive Coach: read the user's recent check-in log + streak and open with a
  // personalized, functional-nutrition insight (educational tone, never medical).
  function coachInsight() {
    const ctx = coachInsightCtx();
    const hit = BRAIN_RULES.filter((r) => r.match(ctx)).sort((a, b) => b.priority - a.priority)[0];
    if (hit) return Object.assign({ id: hit.id, priority: hit.priority }, hit.build(ctx));
    if (silenceEligible(ctx)) return { id: 'silent', priority: 0, kind: 'silent', lead: wt('coach_ins_silent_lead', "You're in good shape today."), why: wt('coach_ins_silent_why', "Nothing needs your attention — we'll tell you when it does."), suggest: [] };
    return null;
  }
  // Compact, personalizing context sent with each Coach message so the LLM answers
  // for THIS member (their plan, recent check-ins, streak, sleep, goals) — not generically.
  // Deliberately EXCLUDES: store.cycle, store.conditions (ADR — eixo A/B never leave the
  // device) AND the computed proteinTarget()/proteinConsumedToday() numbers (decision_hlc_
  // protein_claim_review L4 — a deterministic range applied uniformly is fine; a generative
  // model speaking an individualized protein number back to her starts to look like
  // nutrition counseling, which is the licensure line). The Coach may discuss protein in
  // general, never return HER number.
  function coachContext() {
    const parts = [];
    if (state.week && state.week.days) {
      const day = state.week.days[weekTodayIdx()] || {};
      const meals = WEEK_SLOTS.map((s) => { const r = RECIPES.find((x) => x.id === day[s]); return r ? r.title : null; }).filter(Boolean);
      if (meals.length) parts.push("Today's planned meals: " + meals.join(', ') + '.');
    }
    const energies = last7().slice(-3).map((d) => (state.log[d] || {}).energy).filter(Boolean);
    if (energies.length) parts.push('Recent energy (old→new): ' + energies.join(', ') + '.');
    const tl = state.log[todayKey()] || {};
    if (tl.water != null) parts.push('Water today: ' + tl.water + ' cups.');
    const trend = weightTrend();
    if (trend && trend.dir !== 'flat') parts.push('Weight trend vs last log: ' + trend.dir + ' ' + trend.delta + '.');
    if (store.streak.count) parts.push(store.streak.count + '-day check-in streak.');
    if (state.oura && state.oura.sleep && typeof state.oura.sleep.score === 'number') parts.push('Last night Oura sleep score: ' + state.oura.sleep.score + '/100.');
    if (state.assessment && state.assessment.goals && state.assessment.goals.length) parts.push('Their goals: ' + state.assessment.goals.join(', ') + '.');
    return parts.join(' ').slice(0, 500);
  }
  function coachSuggestMatch(kw) {
    const k = String(kw || '').toLowerCase().trim(); if (!k) return null;
    const byId = RECIPES.find((r) => r.id === k); if (byId) return { type: 'recipe', r: byId };
    const words = k.split(/\s+/).filter((w) => w.length > 3);
    const isTea = /\btea\b|infusion|chamomile|peppermint|fennel|steep|brew|ritual/.test(k);
    const teaMatch = () => TEAS.find((te) => {
      const hay = (te.title + ' ' + te.for.join(' ') + ' ' + te.ingredients + ' ' + te.why).toLowerCase();
      return te.title.toLowerCase().split(/\s+/).some((w) => w.length > 3 && k.includes(w)) || words.some((w) => hay.includes(w));
    });
    const recMatch = () => {
      const meta = (r) => [r.title, r.goals.join(' '), r.tags.join(' ')].join(' ').toLowerCase();
      return RECIPES.find((r) => meta(r).includes(k)) || RECIPES.find((r) => words.some((w) => meta(r).includes(w)))
        || RECIPES.find((r) => words.some((w) => r.ingredients.join(' ').toLowerCase().includes(w)));
    };
    if (isTea) { const te = teaMatch(); if (te) return { type: 'tea', tea: te }; const r = recMatch(); if (r) return { type: 'recipe', r }; }
    else { const r = recMatch(); if (r) return { type: 'recipe', r }; const te = teaMatch(); if (te) return { type: 'tea', tea: te }; }
    return { type: 'recipe', r: cleanAlt(k) }; // graceful fallback — always a real recipe
  }
  function coachSugsHtml(suggest) {
    if (!Array.isArray(suggest) || !suggest.length) return '';
    const seen = new Set(); const cards = [];
    for (const kw of suggest.slice(0, 5)) {
      const m = coachSuggestMatch(kw); if (!m) continue;
      const id = m.type + ':' + (m.type === 'recipe' ? m.r.id : m.tea.title);
      if (seen.has(id)) continue; seen.add(id);
      if (m.type === 'recipe') {
        const r = L(m.r);
        cards.push(`<button class="coachSug" data-open="${esc(r.id)}"><img class="csThumb" src="${esc(r.image)}" alt="" loading="lazy" onerror="this.onerror=null;this.src=window.__hlcPh"/><span class="csInfo"><b>${esc(r.title)}</b><span>Recipe · ${esc(r.macros.kcal)} kcal</span></span><span class="csGo">→</span></button>`);
      } else {
        const te = m.tea;
        cards.push(`<button class="coachSug" data-coachtea="1"><span class="csIcon">${teaSvg}</span><span class="csInfo"><b>${esc(te.title)}</b><span>Tea ritual · ${esc(te.for.slice(0, 2).join(' · '))}</span></span><span class="csGo">→</span></button>`);
      }
    }
    return cards.length ? `<div class="coachSugHint">From your HLC kitchen</div>${cards.join('')}` : '';
  }
  // Same mark as the bottom-nav Coach tab and the onboarding reveal — one identity, not a blank dot.
  const coachAvatar = '<span class="coachAv" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 01-10.9 6.7L4 19.5l1.3-4.1A7.5 7.5 0 1120 11.5z" stroke-linejoin="round"/><path d="M9 11h6M9 13.6h4" stroke-linecap="round"/></svg></span>';
  function coachMsgHtml(m) {
    if (m.role === 'user') return `<div class="cmWrap user"><div class="cmsg user">${esc(m.content)}</div></div>`;
    return `<div class="cmWrap coach"><div class="coachWho">${coachAvatar}<span><b>HLC Coach</b><small>Functional nutrition · educational</small></span></div><div class="cmsg coach">${esc(m.content)}</div>${coachSugsHtml(m.suggest)}</div>`;
  }
  function renderCoach() {
    const gate = el('coachGate'); const app = el('coachApp'); if (!gate || !app) return;
    // Guests taste the Coach right here (composer visible) — the wall only appears once the
    // free taste is spent, and it invites sign-in rather than hiding the conversation.
    gate.style.display = 'none';
    app.style.display = 'flex';
    const c = state.coach;
    const member = isMember();
    const guest = !loggedIn();
    const blocked = !member && coachFreeLeft() <= 0;

    // 1) Thread
    const thread = el('coachThread');
    const ins = c.messages.length ? null : coachInsight();
    // A brand-new guest has no check-in/streak signal for coachInsight() to read yet —
    // don't leave the cold-start empty; prove competence with 2 real picks (tuned to
    // goals if the onboarding already set them, otherwise 2 free, photographable dishes).
    const coldSuggest = () => {
      const rg = tunedGoals();
      const pool = RECIPES.filter((r) => r.level !== 'club' && r.image && (!rg.length || (r.goals || []).some((g) => rg.includes(g))));
      const src = pool.length ? pool : RECIPES.filter((r) => r.level !== 'club' && r.image);
      return src.slice(0, 2).map((r) => r.id);
    };
    let html = c.messages.length
      ? c.messages.map(coachMsgHtml).join('')
      : ins
        ? `<div class="coachEmpty">${coachAvatar}<h3>${wt('coach_ins_h', 'A note from your Coach')}</h3><p class="insP"><b class="insLead">${esc(ins.lead)}</b>${ins.why ? '<span class="insWhy">' + esc(ins.why) + '</span>' : ''}</p></div>${coachSugsHtml(ins.suggest)}`
        : `<div class="coachEmpty">${coachAvatar}<h3>${wt('coach_cold_h', "Hi, I'm your HLC Coach")}</h3><p>${wt('coach_cold_p', "Tell me how you've been feeling or what you're craving — I'll point you to something nourishing to make right now.")}</p></div>${coachSugsHtml(coldSuggest())}`;
    if (c.busy) html += `<div class="cmWrap coach"><div class="coachWho">${coachAvatar}<span><b>HLC Coach</b><small>Thinking…</small></span></div><div class="cmsg coach"><span class="ctyping"><i></i><i></i><i></i></span></div></div>`;
    if (blocked) html += guest
      ? `<div class="paywall" style="margin-top:14px"><div class="eyebrow">${esc(t('coach_eyebrow'))}</div><h3>${esc(t('coach_wall_h'))}</h3><p>${esc(t('coach_wall_p'))}</p><button class="btn fill" data-coachsignin="1">${esc(t('coach_wall_cta'))}</button></div>`
      : `<div class="paywall" style="margin-top:14px"><div class="eyebrow">${esc(t('rec_members_h'))}</div><h3>${wt('coach_used_h', "You've used today's free Coach chats")}</h3><p>${wt('coach_used_p', 'Club members chat with the Coach without limits — plus every protocol, unlimited scans and saved history.')}</p><button class="btn fill" data-tab="protocols">${esc(t('clean_unlock'))}</button></div>`;
    thread.innerHTML = html;

    // 2) Quick-start chips — only on a fresh, open thread
    const chips = el('coachChips');
    const chipsOn = !c.messages.length && !c.busy && !blocked;
    chips.innerHTML = chipsOn
      ? COACH_CHIPS.map(([k, fb]) => { const q = wt(k, fb); return `<button class="coachChip" data-coachask="${esc(q)}">${esc(q)}</button>`; }).join('')
      : '';
    // Unlabelled, these six read as tags describing the screen rather than the one thing
    // a first-time visitor can actually do here.
    const chipsHint = el('coachChipsHint');
    if (chipsHint) chipsHint.textContent = chipsOn ? wt('coach_chips_hint', 'Try asking') : '';

    // 3) Quota line (members unlimited; guests see it's free, no account needed)
    const quota = el('coachQuota');
    if (member || blocked) quota.textContent = '';
    else {
      const left = coachFreeLeft();
      if (left > 0) {
        const base = (left === 1 ? wt('coach_left_one', '{n} free Coach chat left today') : wt('coach_left_many', '{n} free Coach chats left today')).replace('{n}', left);
        quota.textContent = base + (guest ? ' · ' + wt('coach_no_account', 'no account needed') : '');
      } else quota.textContent = '';
    }

    // 4) Composer state
    const input = el('coachInput'); const send = el('coachSend');
    if (input) { input.disabled = blocked; input.placeholder = blocked ? (guest ? t('coach_ph_guest_blocked') : 'Join HLC Club to keep chatting…') : t('coach_ph'); }
    if (send) send.disabled = blocked || c.busy;
  }
  function coachAutoGrow(elm) { if (!elm) return; elm.style.height = 'auto'; elm.style.height = Math.min(elm.scrollHeight, 120) + 'px'; }
  function coachScrollEnd() {
    if (state.view !== 'coach') return;
    const th = el('coachThread'); const last = th && th.lastElementChild;
    if (last) last.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
  const MEAL_TODAY_RE = /\b(eat today|today.*(eat|meal|menu|plan)|what.*(eat|cook|meal)|meal plan|my plan|plano( de)? hoje|hoje.*(com(er|o)|refei)|o que.*com(er|o)|cardápio|card[aá]pio)\b/i;
  function coachAnswerToday() {
    // Local, instant, free: answer "what should I eat today" from the user's OWN plan.
    const c = state.coach;
    if (state.week && state.week.days) {
      const day = state.week.days[weekTodayIdx()] || {};
      const meals = WEEK_SLOTS.map((s) => RECIPES.find((r) => r.id === day[s])).filter(Boolean);
      if (meals.length) {
        const line = meals.map((r) => { const v = L(r); return `${wt('dp_' + v.daypart, v.daypart)} — ${v.title}`; }).join('; ');
        c.messages.push({ role: 'assistant', content: `${wt('coach_today_intro', "Here's your plan for today")}: ${line}. ${wt('coach_today_tap', 'Tap one to open it, or reshuffle from Discover.')}`, suggest: meals.map((r) => r.id) });
        return true;
      }
    }
    c.messages.push({ role: 'assistant', content: wt('coach_today_none', 'You don\'t have a week plan yet — tap "Build my week" on Discover and I\'ll tailor breakfast, lunch and dinner to your goals.'), suggest: [] });
    return true;
  }
  async function sendCoach(raw) {
    const text = String(raw || '').trim().slice(0, 600);
    const c = state.coach;
    if (!text || c.busy) return;
    try { localStorage.setItem('hlc:coachused', '1'); } catch (e) {}
    try { localStorage.setItem('hlc:coachused', '1'); } catch (e) {}
    if (MEAL_TODAY_RE.test(text)) { // answer from the user's plan — no LLM, no quota
      c.messages.push({ role: 'user', content: text });
      const inp = el('coachInput'); if (inp) { inp.value = ''; coachAutoGrow(inp); }
      logSignal('coach', 'meal-ideas'); coachAnswerToday();
      renderCoach(); coachScrollEnd(); return;
    }
    if (!isMember() && coachFreeLeft() <= 0) return renderCoach(); // warm wall (guest taste spent, or non-member out of free)
    c.messages.push({ role: 'user', content: text });
    logSignal('coach', coachTopic(text)); // anonymous, non-PII topic
    if (!isMember()) bumpCoachFree();
    const input = el('coachInput'); if (input) { input.value = ''; coachAutoGrow(input); }
    c.busy = true; renderCoach(); coachScrollEnd();
    try {
      const payload = c.messages.map((m) => ({ role: m.role, content: m.content }));
      const data = await api('/api/coach', { method: 'POST', body: { messages: payload, context: coachContext() } });
      c.messages.push({ role: 'assistant', content: data.reply || "I'm here — tell me a little more and I'll point you to something nourishing.", suggest: Array.isArray(data.suggest) ? data.suggest : [] });
    } catch (e) {
      const err = e && e.data && e.data.error;
      if (e.status === 429 || err === 'guest_limit') { try { localStorage.setItem(coachKey(), String(coachLimit())); } catch (_) {} }
      const msg = e.status === 401 ? 'Please sign in again to keep chatting with your Coach.'
        : (e.status === 429 || err === 'guest_limit') ? t('coach_wall_p')
          : (e.status === 503 || err === 'coach_unavailable') ? 'Your Coach is resting for a moment — please try again shortly.'
            : "I couldn't reach the kitchen just now. Try that again in a moment.";
      c.messages.push({ role: 'assistant', content: msg, suggest: [] });
    } finally {
      c.busy = false; renderCoach(); coachScrollEnd();
    }
  }
  const pillSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="8" width="18" height="8" rx="4"/><path d="M12 8v8"/></svg>';
  function renderSupplements() {
    el('protocolSupps').innerHTML = `<div class="fs">${SUPPLEMENTS.map((s) => `<a class="supp" href="${FULLSCRIPT_URL}" target="_blank" rel="noopener"><span class="suppIc">${pillSvg}</span><span class="si"><b>${esc(s.name)}</b><small>${esc(s.note)} · via your Fullscript</small></span><span class="add">Shop</span></a>`).join('')}<div class="fsnote">Curated through Julia's Fullscript dispensary. Optional — talk to your provider before starting any supplement.</div></div>
      <a class="btn fill" href="${FULLSCRIPT_URL}" target="_blank" rel="noopener" style="margin-top:12px;text-decoration:none">Shop my Fullscript dispensary →</a>`;
  }

  const leafSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6"/></svg>';
  const cartSvg2 = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 4h2l2 12h9l2-8H7"/><circle cx="9.5" cy="19.5" r="1.3"/><circle cx="16.5" cy="19.5" r="1.3"/></svg>';
  // ---- Partners tab: every affiliate link in one honest place. Product-only, commission
  // disclosed, never a "join the business" pitch (Shaklee is MLM-structured — see notes elsewhere).
  const PARTNERS = [
    { name: () => wt('partner_fullscript_h', 'Fullscript dispensary'), note: () => wt('partner_fullscript_p', 'Practitioner-grade supplements, optional'), icon: pillSvg, url: FULLSCRIPT_URL },
    { name: () => wt('partner_shaklee_h', 'Shaklee shelf'), note: () => wt('partner_shaklee_p', 'Daily nutrition, skincare, low-tox home'), icon: leafSvg, url: SHAKLEE_OFFERS_URL },
    { name: () => wt('partner_amazon_h', 'Amazon picks'), note: () => wt('partner_amazon_p', 'Kitchen tools & pantry staples'), icon: cartSvg2, url: AMAZON_URL }
  ];
  function renderPartners() {
    const box = el('partnerCards'); if (!box) return;
    box.innerHTML = `<div class="fs">${PARTNERS.map((p) => `<a class="supp" href="${p.url}" target="_blank" rel="noopener sponsored"><span class="suppIc">${p.icon}</span><span class="si"><b>${esc(p.name())}</b><small>${esc(p.note())}</small></span><span class="add">${wt('partner_visit', 'Visit')}</span></a>`).join('')}<div class="fsnote">${wt('partner_disclosure', 'HLC earns a commission on orders through these links — your price is the same either way. Optional, and secondary to real food; talk to your provider before starting any supplement.')}</div></div>`;
  }

  // ---- Clean Check (Club feature) ----
  function ringHtml(score, color) {
    return `<div class="ring" style="background:conic-gradient(${color} 0 ${score}%, rgba(255,255,255,.08) ${score}% 100%)"><div class="rv"><b style="color:${color}">${score}</b><small>/100</small></div></div>`;
  }
  function cleanAlt(name) {
    const t = name.toLowerCase();
    const map = [['cooki', 'twix'], ['brownie', 'fudge-brownie'], ['cheesecake', 'berry-cheesecake'], ['caramel', 'date-caramel'], ['coconut', 'coconut-kisses'], ['peanut', 'pb-fudge'], ['lemon', 'lemon-tart'], ['strawberr', 'strawberry-bonbons'], ['bar', 'twix'], ['truffle', 'brigadeiro'], ['chocolate', 'fudge-brownie'], ['candy', 'strawberry-bonbons']];
    const hit = map.find(([k]) => t.includes(k));
    return RECIPES.find((r) => r.id === (hit ? hit[1] : 'brigadeiro')) || RECIPES[0];
  }
  // Clean Check = the free acquisition hook (Open Food Facts = $0). Non-members get
  // a small daily allowance; the wall lands on DEPTH, not on first touch.
  const FREE_CLEAN_PER_DAY = 3;
  const cleanKey = () => 'hlc:cleanfree:' + new Date().toISOString().slice(0, 10);
  const cleanFreeUsed = () => +(localStorage.getItem(cleanKey()) || 0);
  const cleanFreeLeft = () => Math.max(0, FREE_CLEAN_PER_DAY - cleanFreeUsed());
  const bumpCleanFree = () => localStorage.setItem(cleanKey(), cleanFreeUsed() + 1);
  function quotaText() {
    const left = cleanFreeLeft();
    return left > 0 ? `${left} free scan${left === 1 ? '' : 's'} left today` : 'Last free scan today · members go unlimited';
  }
  // Fills the dead space below "Check it" before any scan — real photographic
  // recipes, not a hint. Hides itself once a scan/search result is showing.
  function renderCleanIdeas() {
    const host = el('cleanIdeas'); if (!host) return;
    const result = el('cleanResult');
    if (result && result.innerHTML.trim()) { host.innerHTML = ''; return; }
    const pool = RECIPES.filter((r) => (r.daypart || '') === 'dessert' && r.image).slice(0, 3);
    if (!pool.length) { host.innerHTML = ''; return; }
    const rows = pool.map((r) => { r = L(r); return `<button class="coachSug" data-open="${esc(r.id)}"><img class="csThumb" src="${esc(r.image)}" alt="" loading="lazy" onerror="this.onerror=null;this.src=window.__hlcPh"/><span class="csInfo"><b>${esc(r.title)}</b><span>${esc(t('clean_ideas_sub', 'Recipe'))} · ${esc(r.macros.kcal)} kcal</span></span><span class="csGo">→</span></button>`; }).join('');
    host.innerHTML = `<div class="sec-h">${esc(t('clean_ideas_h', 'Make this instead'))}</div>${rows}`;
  }
  function renderClean() {
    const member = isMember();
    const blocked = !member && cleanFreeLeft() <= 0;
    el('cleanGate').style.display = blocked ? 'block' : 'none';
    el('cleanTool').style.display = blocked ? 'none' : 'block';
    if (blocked) {
      el('cleanGate').innerHTML = `<div class="paywall"><div class="eyebrow">${esc(t('rec_members_h'))}</div><h3>You've used today's free scans</h3><p>Members scan unlimited — plus full plate macros, saved history and cleaner swaps.</p><button class="btn fill" data-tab="protocols">${esc(t('clean_unlock'))}</button></div>`;
      return;
    }
    renderCleanHistory();
    renderCleanIdeas();
    if (!member) {
      let line = el('cleanQuotaLine');
      if (!line) { el('cleanTool').insertAdjacentHTML('afterbegin', '<div id="cleanQuotaLine" style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--gold);font-weight:600;margin:0 0 12px"></div>'); line = el('cleanQuotaLine'); }
      line.textContent = quotaText();
    } else {
      const line = el('cleanQuotaLine'); if (line) line.remove();
    }
  }
  function runCleanCheck() {
    const q = el('cleanInput').value.trim();
    if (q) lookupClean('q=' + encodeURIComponent(q), `“${q}”`, q);
  }
  function lookupBarcode(code) {
    setView('clean');
    lookupClean('barcode=' + encodeURIComponent(code), `barcode ${code}`);
  }
  // Dígito verificador de EAN-8/EAN-13/UPC-A (mód. 10). Pega o erro de digitação ANTES de
  // gastar uma consulta e de devolver "produto não encontrado", que faria a pessoa achar
  // que o produto não existe quando na verdade ela trocou um número.
  function digitoConfere(d) {
    if (!/^\d+$/.test(d) || d.length < 8 || d.length > 14) return false;
    if (![8, 12, 13, 14].includes(d.length)) return true;   // formato fora do mód.10: não barra
    const n = d.split('').map(Number), dv = n.pop();
    const soma = n.reverse().reduce((a, v, i) => a + v * (i % 2 === 0 ? 3 : 1), 0);
    return (10 - (soma % 10)) % 10 === dv;
  }
  // Saída garantida do scanner: os dígitos embaixo do código sempre podem ser digitados.
  function mostrarCampoDoCodigo() {
    const row = el('scanCodeRow'); if (!row) return;
    row.hidden = false;
    el('scanStatus').textContent = t('scan_code_ask');
    const i = el('scanCodeInput'); if (i) { i.value = ''; setTimeout(() => i.focus(), 60); }
  }
  function buscarCodigoDigitado() {
    const i = el('scanCodeInput'); if (!i) return;
    const d = String(i.value || '').replace(/\D/g, '');
    if (!digitoConfere(d)) { el('scanStatus').textContent = t('scan_code_bad'); i.focus(); i.select(); return; }
    const row = el('scanCodeRow'); if (row) row.hidden = true;
    stopScan();
    lookupBarcode(d);
  }
  async function lookupClean(query, label, term) {
    state._lastClean = { query, label, term }; // remembered for the error-state retry
    el('cleanResult').innerHTML = cleanSkeleton();
    try {
      const data = await api('/api/clean?' + query);
      if (!isMember()) { bumpCleanFree(); const l = el('cleanQuotaLine'); if (l) l.textContent = quotaText(); }
      // Name search → a candidate LIST to pick from (never a blind top-1 like "almox grillburger").
      if (data.results) {
        if (!data.results.length) {
          const wf0 = wholeFoodMatch(term || '');
          if (wf0) { logSignal('scan', wf0.name); renderWholeFood(wf0); addCleanHistory({ query, label, name: wf0.name, brand: '', img: '', score: 92 }); return; }
          el('cleanResult').innerHTML = emptyBox('box', t('clean_nomatch_h'), t('clean_nomatch_p')); return;
        }
        renderCleanPicker(data.results, data.corrected);
        return;
      }
      const p = data.product;
      const wf = wholeFoodMatch(term || (p && p.product_name) || '');
      if (!p || !p.product_name) {
        if (wf) { logSignal('scan', wf.name); renderWholeFood(wf); addCleanHistory({ query, label, name: wf.name, brand: '', img: '', score: 92 }); return; }
        el('cleanResult').innerHTML = emptyBox('box', t('clean_nomatch_h'), t('clean_nomatch_p')); return;
      }
      logSignal('scan', scanDetail(p, wf)); // anonymous: a food category / brand, never a person
      renderCleanResult(p, data.alternatives || [], wf);
      addCleanHistory({ query, label, name: p.product_name, brand: p.brands || '', img: p.image_small_url || '', score: cleanScore(p).score });
    } catch (e) {
      el('cleanResult').innerHTML = errorBox('Could not reach the food database', 'Check your connection and try again.', 'data-clean-retry');
    }
  }
  // A tap-to-choose list for name searches — the user picks the exact product, then we run
  // the full Clean Check on its barcode. Fixes the old "blind top-1 = wrong product" bug.
  function renderCleanPicker(results, corrected) {
    const rows = results.map((r) => `<button class="arow" data-pickcode="${esc(r.code)}" data-pickname="${esc(r.product_name)}"><div class="apic">${r.image_small_url ? `<img src="${esc(r.image_small_url)}" alt="" loading="lazy"/>` : ''}</div><div class="ainfo"><h3>${esc(r.product_name)}</h3><div class="amini">${esc(r.brands || '')}</div></div><span class="ago">→</span></button>`).join('');
    const note = corrected ? `<p style="font-size:12.5px;color:var(--mut);margin:2px 2px 12px">${esc(t('clean_showing_for'))} <b style="color:var(--cream)">${esc(corrected)}</b></p>` : '';
    el('cleanResult').innerHTML = `<div class="sec-h">${esc(t('clean_pick'))}</div>${note}${rows}`;
    renderCleanIdeas();
  }
  // Reduce a scanned product to an ANONYMOUS aggregate signal: a whole-food name, else the
  // most-specific canonical category slug, else the brand. Never a person or a barcode.
  function scanDetail(p, wf) {
    if (wf && wf.name) return wf.name;
    const canon = (p.categories_tags || []).filter((tg) => /^en:[a-z0-9-]+$/.test(tg));
    if (canon.length) return canon[canon.length - 1].replace(/^en:/, '').replace(/-/g, ' ');
    const brand = Array.isArray(p.brands) ? p.brands[0] : String(p.brands || '').split(',')[0];
    return (brand || '').trim() || null;
  }
  function recipeRow(r) {
    r = L(r);
    return `<button class="arow" data-open="${r.id}"><div class="apic"><img src="${r.image}" alt=""/></div><div class="ainfo"><h3>${esc(r.title)}</h3><div class="amini">${esc(r.tags.slice(0, 2).join(' · '))}</div></div><span class="ago">→</span></button>`;
  }
  function systemsHtml(wf) {
    const b = integrativeSystems(wf);
    const rows = [];
    if (b.endo.length) rows.push(['endo', t('sys_endo'), b.endo.slice(0, 3).join('; ')]);
    if (b.neuro.length) rows.push(['neuro', t('sys_neuro'), b.neuro.slice(0, 3).join('; ')]);
    if (b.horm.length) rows.push(['horm', t('sys_horm'), b.horm.slice(0, 3).join('; ')]);
    if (!rows.length) return '';
    return `<div class="sec-h">${esc(t('clean_integrative'))}</div><div class="sysList">${rows.map((r) => `<div class="sysRow"><span class="sysIco ${r[0]}">${esc(r[1])}</span><p>${esc(r[2])}</p></div>`).join('')}</div>`;
  }
  function wholeFoodHtml(wf) {
    const recs = (wf.recipeIds || []).map((id) => RECIPES.find((r) => r.id === id)).filter(Boolean);
    const tags = functionalTags(wf);
    const tagsHtml = tags.length ? `<div class="diet">${tags.map(([c, l]) => `<span class="dchip ${c}">${esc(l)}</span>`).join('')}</div>` : '';
    return `<div class="sec-h">${esc(wf.name)}</div><p class="leadp">${esc(t('wf_benefits'))}</p>
      ${tagsHtml}
      <ul class="wfben">${localizedBenefits(wf).map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
      <div class="src">${esc(t('wf_funcnote'))}</div>
      <div class="wfNutri">
        ${nutrientRows(wf.vitamins) ? `<h5>${esc(t('wf_vitamins'))}</h5>${nutrientRows(wf.vitamins)}` : ''}
        ${nutrientRows(wf.minerals) ? `<h5>${esc(t('wf_minerals'))}</h5>${nutrientRows(wf.minerals)}` : ''}
        ${nutrientRows(wf.antioxidants) ? `<h5>${esc(t('wf_antiox'))}</h5>${nutrientRows(wf.antioxidants)}` : ''}
      </div>
      ${systemsHtml(wf)}
      ${recs.length ? `<div class="sec-h">${esc(t('wf_recipes'))}</div>${recs.map(recipeRow).join('')}` : ''}`;
  }
  function goodHtml(p) {
    const g = goodItems(p);
    if (!g.length) return '';
    return `<div class="sec-h">${esc(t('clean_good_why'))}</div>${g.map((x) => `<div class="harm good"><div class="ht"><div class="htop"><b>${esc(x.name)}</b></div><small>${esc(x.why)}</small></div></div>`).join('')}`;
  }
  function renderWholeFood(wf) {
    el('cleanResult').innerHTML = `
      <div class="scanned"><div class="sthumb">◍</div><div class="st"><div class="sbr">${esc(t('wf_whole'))}</div><div class="snm">${esc(wf.name)}</div></div></div>
      <div class="diet"><span class="dchip clean">${esc(t('diet_clean'))}</span></div>
      ${wholeFoodHtml(wf)}
      <div class="cwhy"><div class="src">${esc(t('wf_disclaimer'))}</div></div>`;
    renderCleanIdeas();
  }
  /* FS-MATCH-START */
  // Fullscript on the scan. Fires ONLY when the scanned product is itself a supplement/powder
  // (Open Food Facts category tags first, a short list of unambiguous names as fallback) — never
  // a whole food, never from anything about the person (the protein-review L6 line: no product
  // is ever suggested off a personal deficit). The score is computed before and independently of
  // this card, and the card says so out loud. `key` doubles as the anonymous click-signal detail.
  // [key, category-tag rule, product-name rule, name-match also needs a supplement FORM word]
  // Real Open Food Facts data forced two guards a synthetic test missed: a protein BAR is filed
  // under `dietary-supplements` there, and "Chobani Probiotic" is a yogurt drink. So foods are
  // excluded first, and ambiguous topic words (probiotic, electrolyte) need a form word
  // (capsule, powder, mix...) when matched by name alone.
  const FS_NOT_TAG = /protein-bar|cereal-bar|snack|biscuit|breakfast-cereal|yogurt|yoghurt|fermented-milk|dairy-dessert/;
  const FS_NOT_NAME = /\bbars?\b|cereal|yogurt|yoghurt|\bbites?\b|\bchips\b|crisps|granola/;
  const FS_FORM = /powder|capsule|softgel|soft gel|tablet|gumm(y|ies)|\bcaps\b|\bmix\b|drops|supplement/;
  const FS_RULES = [
    ['protein', /protein-powder|whey-protein|whey-powder|plant-protein-powder/, /protein powder|whey|protein isolate|plant protein/, false],
    ['probiotic', /probiotic/, /probiotic/, true],
    ['omega', /fish-oil|omega-3|cod-liver-oil|krill/, /fish oil|omega[- ]?3|krill oil|cod liver/, false],
    ['electrolyte', /electrolyte|rehydration/, /electrolyte|hydration (mix|powder)|rehydrat/, true],
    ['collagen', /collagen/, /collagen (peptides|powder)/, false],
    ['greens', /greens-powder|superfood-powder/, /greens (powder|blend)|super ?greens/, false],
    ['creatine', /creatine/, /creatine/, false],
    ['vitamin', /dietary-supplement|food-supplement|multivitamin|vitamin-d|vitamin-c|vitamin-b|mineral-supplement|magnesium-supplement/, /multivitamin|vitamin (d3?|c|b12|k2)\b|magnesium (glycinate|citrate)|gummy vitamin/, false]
  ];
  // Room for Julia to drop curated Fullscript plan links per category later, no code change.
  const FS_CATEGORY_URLS = {};
  function fullscriptMatch(p) {
    const tags = (p.categories_tags || []).join(' ').toLowerCase();
    const name = ((p.product_name || '') + ' ' + (p.brands || '')).toLowerCase();
    if (FS_NOT_TAG.test(tags) || FS_NOT_NAME.test(name)) return null;
    for (const [key, tagRe, nameRe, needsForm] of FS_RULES) {
      if (tagRe.test(tags)) return key;
      if (nameRe.test(name) && (!needsForm || FS_FORM.test(name))) return key;
    }
    return null;
  }
  /* FS-MATCH-END */
  function fullscriptScanHtml(p, score) {
    const key = fullscriptMatch(p);
    if (!key) return '';
    const href = FS_CATEGORY_URLS[key] || FULLSCRIPT_URL;
    const head = score >= 80 ? wt('fs_scan_h_ok', 'Clean label. Want to compare?') : wt('fs_scan_h_up', 'A practitioner-grade version of this');
    return `<div class="sec-h">${wt('fs_scan_sec', 'Practitioner-grade option')}</div><div class="fs">
      <a class="supp" href="${href}" target="_blank" rel="noopener sponsored" data-fsclick="scan-${key}"><span class="suppIc">${pillSvg}</span><span class="si"><b>${esc(head)}</b><small>${esc(wt('fs_scan_p', 'Supplements and powders vary a lot in quality. Same category, through my Fullscript dispensary.'))}</small></span><span class="add">${esc(wt('fs_scan_cta', 'Compare'))}</span></a>
      <div class="fsnote">${esc(wt('fs_scan_disc', 'HLC earns a commission if you order through Fullscript. It never changes the score above. Optional — talk to your provider before starting any supplement.'))}</div></div>`;
  }
  function renderCleanResult(p, alternatives = [], wf = null) {
    const q2 = cleanScore(p);
    const alt = cleanAlt(p.product_name); const altL = L(alt);
    const altQ = recipeQuality(alt);
    const harm = harmfulItems(p);
    const orig = originInfo(p);
    const diet = dietaryInfo(p);
    const n = p.nutriments || {};
    const isClean = q2.score >= 80 && harm.length === 0 && (p.nova_group ? p.nova_group <= 2 : true);
    // Cross the signals into one calm, positive read.
    const summary = (() => {
      const bits = [];
      if (p.nova_group >= 4) bits.push('it leans ultra-processed');
      if ((n.sugars_100g ?? 0) > 22) bits.push('sugar runs high');
      else if ((n.sugars_100g ?? 0) > 10) bits.push('there’s a fair bit of sugar');
      if (harm.some((h) => h.sev === 'bad')) bits.push(`a few additives are worth skipping${harm.some((h) => h.banned) ? ' (one is even restricted abroad)' : ''}`);
      const issue = bits.slice(0, 2).join(' and ');
      if (q2.score >= 80) return 'Lovely pick — this is whole, real food your body recognizes. Enjoy it freely.';
      if (q2.score >= 60) return issue ? `Solid choice overall — just note ${issue}. There’s an even cleaner swap below.` : 'Solid, clean choice — nothing here to worry about.';
      if (q2.score >= 40) return `A middle-of-the-road one${issue ? `: ${issue}` : ''}. Good news — your cleaner swaps are right below.`;
      return `An easy one to upgrade${issue ? `: ${issue}` : ''}. No worries — the swaps below give you the same craving, cleaner.`;
    })();
    const chips = (isClean ? ['diet_clean'] : []).concat(diet.good);
    const dietHtml = chips.length ? `<div class="diet">${chips.map((g, i) => `<span class="dchip${isClean && i === 0 ? ' clean' : ''}">${esc(t(g))}</span>`).join('')}</div>` : '';
    const harmHtml = harm.length ? `<div class="sec-h">${esc(t('clean_know'))}</div><p class="leadp">${esc(t('clean_know_lead'))}</p>${harm.map((h) => `<div class="harm ${h.sev}"><div class="ht"><div class="htop"><b>${esc(h.name)}</b>${h.cat ? `<span class="catpill">${esc(h.cat)}</span>` : ''}</div><small>${esc(h.why)}</small>${h.banned ? `<span class="banpill">⊘ ${esc(h.banned)}</span>` : ''}</div></div>`).join('')}` : '';
    const brandRows = (alternatives && alternatives.length) ? `<div class="brands">${alternatives.map((a) => `<div class="brow"><div class="bpic">${a.img ? `<img src="${esc(a.img)}" alt=""/>` : '◍'}</div><div class="binfo"><h4>${esc(a.name)}</h4><div class="bmini">${a.brand ? esc(a.brand) + ' · ' : ''}Nutri-Score ${String(a.grade || '').toUpperCase()}</div></div><span class="bgrade g-${esc(a.grade)}">${String(a.grade || '').toUpperCase()}</span></div>`).join('')}</div>` : '';
    const swapsHtml = `<div class="sec-h">${esc(t('clean_swaps'))}</div><p class="leadp">${esc(t('clean_swaps_lead'))}</p>${brandRows}<button class="arow" data-open="${alt.id}"><div class="apic"><img src="${alt.image}" alt=""/></div><div class="ainfo"><h3>${esc(t('clean_make_home'))} · ${esc(altL.title)}</h3><div class="amini"><b style="color:${altQ.band.color}">Quality ${altQ.score}</b> · whole-food · ${esc(altL.tags.slice(0, 2).join(' · '))}</div></div><span class="ago">→</span></button>${brandRows ? `<div class="src">Cleaner options in the same category · Open Food Facts.</div>` : ''}`;
    const detailRows = [];
    if (diet.allergens.length) detailRows.push(`<div class="orow bad"><span>${esc(t('clean_contains'))}</span><b>${esc(diet.allergens.join(', '))}</b></div>`);
    if (diet.traces.length) detailRows.push(`<div class="orow warn"><span>${esc(t('clean_traces'))}</span><b>${esc(diet.traces.join(', '))}</b></div>`);
    if (orig.origins.length) detailRows.push(`<div class="orow"><span>${esc(t('clean_origin'))}</span><b>${esc(orig.origins.join(', '))}</b></div>`);
    if (orig.made.length) detailRows.push(`<div class="orow"><span>${esc(t('clean_made'))}</span><b>${esc(orig.made.join(', '))}</b></div>`);
    if (!orig.origins.length && !orig.made.length) detailRows.push(`<div class="orow"><span>${esc(t('clean_origin'))}</span><b class="mut">${esc(t('clean_origin_no'))}</b></div>`);
    const detailsHtml = `<div class="sec-h">${esc(t('clean_good_to_know'))}</div><div class="origin">${detailRows.join('')}</div>`;
    // Inflammation load + per-driver anti-inflammatory swap (features 1/2/6).
    const inf = inflammationLoad(p);
    const infColor = inf.level === 'high' ? '#e2675f' : inf.level === 'moderate' ? '#d9a441' : '#4caf6a';
    const inflammationHtml = `<div class="sec-h">${esc(t('clean_inflammation'))}</div>
      <div class="inflRow"><span class="inflBadge" style="background:${infColor}">${esc(t('infl_' + inf.level))}</span><p class="leadp" style="margin:0">${esc(t('clean_inflammation_lead'))}</p></div>
      ${inf.drivers.map((d) => `<div class="harm warn"><div class="ht"><div class="htop"><b>${esc(d.name)}</b></div><small>↪ ${esc(t('clean_swap_to'))} ${esc(d.swap)}</small></div></div>`).join('')}`;
    // Make it work harder (feature 4).
    const tips = boostTips(p);
    const tipsHtml = tips.length ? `<div class="sec-h">${esc(t('clean_boost'))}</div>${tips.map((x) => `<div class="tipRow"><span class="tipDot">✦</span><p>${esc(x)}</p></div>`).join('')}` : '';
    // Anti-Inflammatory Foundation cross-sell when the load isn't low (feature 5).
    const protoCta = inf.level !== 'low' ? `<button class="arow ctaProto" data-tab="protocols"><div class="apic"><img src="/assets/covers/cover-protocol-anti-inflammatory.png" alt=""/></div><div class="ainfo"><h3>${esc(t('clean_proto_cta'))}</h3><div class="amini">${esc(t('clean_proto_sub'))}</div></div><span class="ago">→</span></button>` : '';
    el('cleanResult').innerHTML = `
      <div class="scanned"><div class="sthumb">${p.image_small_url ? `<img src="${p.image_small_url}" alt=""/>` : '◍'}</div><div class="st"><div class="sbr">${esc(p.brands || 'Product')}</div><div class="snm">${esc(p.product_name)}</div></div></div>
      <div class="scoreRow">${ringHtml(q2.score, q2.band.color)}<div class="slab"><span class="sbadge" style="background:${q2.band.color}">${q2.band.label}</span><p class="summary">${esc(summary)}</p></div></div>
      ${dietHtml}
      <div class="qbalance"><div class="qb-lbls"><span>${esc(t('clean_calq'))}</span><span>${q2.antiPct}${esc(t('clean_anti'))}</span></div><div class="qb-track"><i style="width:${q2.antiPct}%"></i></div></div>
      <div class="sec-h">${esc(t('clean_at_glance'))}</div>
      ${q2.flags.map((f) => `<div class="flag ${f.k}"><span class="fdot"></span><div class="ft">${esc(f.t)}<small>${esc(f.s)}</small></div><span class="fv">${esc(f.v)}</span></div>`).join('')}
      ${goodHtml(p)}
      ${wf ? wholeFoodHtml(wf) : ''}
      ${inflammationHtml}
      ${harmHtml}
      ${tipsHtml}
      ${swapsHtml}
      ${fullscriptScanHtml(p, q2.score)}
      ${protoCta}
      ${detailsHtml}
      <div class="cwhy"><p><b>How we read it:</b> we cross processing (NOVA), Nutri-Score, sugar, additives and ingredient origin into one score, with an anti-inflammatory overlay. More whole, less processed = higher.</p><div class="src">Data: Open Food Facts · NOVA · educational, not medical advice.</div></div>`;
    renderCleanIdeas();
  }

  // ---- Clean Check search history (per device) ----
  function addCleanHistory(entry) {
    const hist = store.cleanHistory.filter((h) => h.query !== entry.query);
    hist.unshift(entry);
    store.cleanHistory = hist;
    renderCleanHistory();
  }
  function renderCleanHistory() {
    const box = el('cleanHistory'); if (!box) return;
    const hist = store.cleanHistory;
    if (!hist.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="chRow"><span class="chTitle">${esc(t('clean_recent'))}</span><button class="chClear" id="chClear" type="button">${esc(t('clean_clear'))}</button></div>`
      + `<div class="chList">` + hist.map((h, i) => `<button class="chItem" type="button" data-hi="${i}">${h.img ? `<img src="${esc(h.img)}" alt=""/>` : '<span class="chDot">◍</span>'}<span class="chName">${esc(h.name || h.label || h.query)}</span>${h.score != null ? `<span class="chScore">${h.score}</span>` : ''}</button>`).join('') + `</div>`;
    el('chClear').onclick = () => { store.cleanHistory = []; renderCleanHistory(); };
    box.querySelectorAll('.chItem').forEach((b) => { b.onclick = () => { const h = store.cleanHistory[+b.dataset.hi]; if (h) lookupClean(h.query, h.label || `“${h.name}”`, h.name); }; });
  }

  // ---- Rate my plate (anti-inflammatory plate score) ----
  const INFLAM_FOODS = [
    [['soda', 'soft drink', 'refrigerante', 'refresco', 'coke', 'cola'], 'Soda'],
    [['candy', 'sweets', 'doce', 'dulce', 'gummy', 'lollipop'], 'Candy'],
    [['fried', 'fritura', 'frito', 'fries', 'batata frita'], 'Fried food'],
    [['white bread', 'pão branco', 'pan blanco', 'white rice', 'arroz branco'], 'Refined carbs'],
    [['processed meat', 'bacon', 'sausage', 'salsicha', 'embutido', 'ham', 'presunto', 'salami', 'hot dog'], 'Processed meat'],
    [['chips', 'crisps', 'salgadinho', 'doritos'], 'Chips'],
    [['fast food', 'burger', 'hambúrguer', 'pizza', 'nugget'], 'Fast food'],
    [['alcohol', 'beer', 'wine', 'álcool', 'cerveja', 'vinho', 'drink'], 'Alcohol'],
    [['ice cream', 'sorvete', 'helado'], 'Ice cream'],
    [['pastry', 'cake', 'bolo', 'doughnut', 'donut', 'cookie', 'biscoito'], 'Pastry / cake'],
    [['margarine', 'margarina', 'vegetable oil', 'óleo de soja', 'seed oil'], 'Refined oils'],
    [['energy drink', 'energético'], 'Energy drink']
  ];
  let plate = [];
  function classifyPlateFood(name) {
    const wf = wholeFoodMatch(name);
    if (wf) { const ai = antiInflamLevel(wf); const w = ai === 'high' ? 2 : ai === 'med' ? 1 : (detoxSupport(wf) || gutSupport(wf)) ? 1 : 0; return { name: wf.name, w, kind: w >= 1 ? 'good' : 'neutral' }; }
    const tl = name.toLowerCase();
    for (const [keys, label] of INFLAM_FOODS) { if (keys.some((k) => tl.includes(k))) return { name: label, w: -2, kind: 'inflam' }; }
    return { name: name.replace(/\b\w/g, (c) => c.toUpperCase()), w: 0, kind: 'neutral' };
  }
  function addPlateFood(name) {
    name = String(name || '').trim(); if (!name) return;
    const it = classifyPlateFood(name);
    if (plate.some((x) => x.name.toLowerCase() === it.name.toLowerCase())) return;
    plate.push(it); renderPlate();
  }
  function renderPlate() {
    const sugg = el('plateSugg'); const items = el('plateItems'); const res = el('plateResult');
    if (!items) return;
    const SUGG = ['Salmon', 'Blueberries', 'Spinach', 'Turmeric', 'Olive oil', 'Walnuts', 'Avocado', 'Green tea'];
    sugg.innerHTML = `<div class="plateSuggRow">${SUGG.filter((s) => !plate.some((p) => p.name.toLowerCase() === s.toLowerCase())).slice(0, 6).map((s) => `<button class="suggChip" type="button" data-add="${esc(s)}">+ ${esc(s)}</button>`).join('')}</div>`;
    sugg.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => addPlateFood(b.dataset.add); });
    items.innerHTML = plate.length ? `<div class="plateChips">${plate.map((it, i) => `<span class="plateChip ${it.kind}">${esc(it.name)}<button type="button" data-rm="${i}" aria-label="remove">×</button></span>`).join('')}</div>` : '';
    items.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { plate.splice(+b.dataset.rm, 1); renderPlate(); }; });
    if (!plate.length) { res.innerHTML = ''; plateNutrition = null; return; }
    const sum = plate.reduce((a, x) => a + x.w, 0);
    const score = clamp(Math.round(50 + sum * 9), 5, 99);
    const bnd = band(score);
    const good = plate.filter((x) => x.kind === 'good');
    const bad = plate.filter((x) => x.kind === 'inflam');
    const tip = bad.length ? t('plate_tip_swap') : good.length >= 3 ? t('plate_tip_great') : t('plate_tip_add');
    const nu = plateNutrition;
    const calHtml = (nu && nu.kcal) ? `<div class="calCard"><div class="calBig"><b>${nu.kcal}</b><span>${esc(t('plate_kcal'))}</span></div><div class="macros"><span><b>${nu.protein}g</b>${esc(t('mac_protein'))}</span><span><b>${nu.carbs}g</b>${esc(t('mac_carbs'))}</span><span><b>${nu.fat}g</b>${esc(t('mac_fat'))}</span></div><div class="src">${esc(t('plate_est_note'))}</div></div>` : '';
    res.innerHTML = `
      ${calHtml}
      <div class="scoreRow">${ringHtml(score, bnd.color)}<div class="slab"><span class="sbadge" style="background:${bnd.color}">${esc(bnd.label)}</span><p class="summary">${esc(t('plate_summary'))}</p></div></div>
      ${good.length ? `<div class="sec-h">${esc(t('plate_lifting'))}</div><div class="diet">${good.map((x) => `<span class="dchip clean">${esc(x.name)}</span>`).join('')}</div>` : ''}
      ${bad.length ? `<div class="sec-h">${esc(t('plate_weighing'))}</div><div class="diet">${bad.map((x) => `<span class="dchip" style="color:#f0b8b3;background:rgba(226,103,95,.14);border-color:rgba(226,103,95,.4)">${esc(x.name)}</span>`).join('')}</div>` : ''}
      <div class="tipRow"><span class="tipDot">✦</span><p>${esc(tip)}</p></div>
      ${score < 70 ? `<button class="arow ctaProto" data-tab="protocols"><div class="apic"><img src="/assets/covers/cover-protocol-anti-inflammatory.png" alt=""/></div><div class="ainfo"><h3>${esc(t('clean_proto_cta'))}</h3><div class="amini">${esc(t('clean_proto_sub'))}</div></div><span class="ago">→</span></button>` : ''}`;
  }
  // Scan a whole plate. Primary: server vision (foods + portion + calories/macros, Workers AI).
  // Fallback: on-device SigLIP multi-label (foods only, no calories) so it always works.
  let plateNutrition = null;
  async function scanPlate(file) {
    if (!file) return;
    const note = el('plateNote'); if (note) note.textContent = t('scan_identify');
    const pr = el('plateResult'); const showedSkel = !!pr && !plate.length; // skeleton only when nothing's on the plate yet
    if (showedSkel) pr.innerHTML = plateSkeleton();
    try {
      const res = await fetch(API + '/api/plate-vision', { method: 'POST', headers: store.token ? { authorization: `Bearer ${store.token}`, 'content-type': 'application/octet-stream' } : { 'content-type': 'application/octet-stream' }, body: file });
      if (res.ok) {
        const data = await res.json();
        const items = (data.items || []).filter((x) => x.name);
        if (items.length) {
          plateNutrition = items.reduce((a, x) => ({ kcal: a.kcal + (x.kcal || 0), protein: a.protein + (x.protein || 0), carbs: a.carbs + (x.carbs || 0), fat: a.fat + (x.fat || 0) }), { kcal: 0, protein: 0, carbs: 0, fat: 0 });
          items.forEach((x) => addPlateFood(x.name));
          if (note) note.textContent = t('plate_found').replace('{n}', items.length);
          return;
        }
      }
      // Sem Club e sem cota do dia: convite honesto, NUNCA download silencioso.
      // O modelo on-device pesa 201 MB — no celular, em dados móveis, era o "travou".
      let motivo = ''; try { motivo = ((await res.json()) || {}).error || ''; } catch {}
      if (motivo === 'guest_limit') { if (note) note.textContent = t('plate_club'); return; }
      if (motivo === 'busy_today')  { if (note) note.textContent = t('plate_busy'); return; }
      oferecerPratoLocal(file, note);   // falha de servidor: oferece o local, com o tamanho na frente
    } catch (e) {
      oferecerPratoLocal(file, note);   // rede caiu: idem — a pessoa escolhe, não o app
    } finally {
      if (showedSkel && !plate.length && pr) pr.innerHTML = ''; // nothing recognized → drop the skeleton
    }
  }
  // O reconhecimento no aparelho baixa ~201 MB na primeira vez. Isso NUNCA pode começar
  // sozinho: no celular parece que o app travou (foi exatamente o sintoma reportado).
  // Aqui a pessoa vê o custo e decide. Uma vez baixado, o modelo fica em cache e o botão
  // some do caminho — por isso não escondemos a capacidade, só paramos de impô-la.
  function oferecerPratoLocal(file, note) {
    if (!note) return;
    if (foodClf) return void scanPlateLocal(file, note);   // já baixado antes: usa direto
    note.textContent = '';
    const txt = document.createElement('span'); txt.textContent = t('plate_local_ask') + ' ';
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ghost'; b.textContent = t('plate_local_go');
    b.style.marginTop = '6px';
    b.onclick = () => { note.textContent = t('scan_identify'); scanPlateLocal(file, note); };
    note.appendChild(txt); note.appendChild(b);
  }
  async function scanPlateLocal(file, note) {
    let url = '';
    try {
      if (!tfLib) tfLib = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.0.2');
      tfLib.env.allowLocalModels = false;
      if (!foodClf) foodClf = await tfLib.pipeline('zero-shot-image-classification', 'Xenova/siglip-base-patch16-224');
      url = URL.createObjectURL(file);
      const labels = WHOLE_FOODS.map((w) => 'a photo of ' + w.name.toLowerCase()).concat(['a packaged or processed food product', 'a plain background', 'a person', 'a document or text']);
      const out = await foodClf(url, labels);
      const foods = out.filter((o) => { const i = labels.indexOf(o.label); return i > -1 && i < WHOLE_FOODS.length; });
      let picked = foods.filter((o) => o.score >= 0.10).slice(0, 6);
      if (!picked.length && foods[0] && foods[0].score >= 0.06) picked = [foods[0]];
      if (!picked.length) { if (note) note.textContent = t('plate_noid'); return; }
      picked.forEach((o) => addPlateFood(WHOLE_FOODS[labels.indexOf(o.label)].name));
      if (note) note.textContent = t('plate_found').replace('{n}', picked.length);
    } catch (e) { if (note) note.textContent = t('scan_noid'); }
    finally { if (url) URL.revokeObjectURL(url); }
  }
  function setCleanMode(mode) {
    const prod = mode !== 'plate';
    el('ccProduct').style.display = prod ? 'block' : 'none';
    el('ccPlate').style.display = prod ? 'none' : 'block';
    el('ccTabProduct').classList.toggle('active', prod);
    el('ccTabPlate').classList.toggle('active', !prod);
    if (!prod) renderPlate();
  }

  /* ------------------------- barcode / QR / photo scanner ------------------- */
  let scanner = null;
  // Load the scanner lib from our OWN origin first (instant, SW-precached, works on flaky
  // store wifi / offline); fall back to the CDN only if the vendored copy is ever missing.
  async function ensureScanner() {
    if (window.Html5Qrcode) return;
    try { await loadScript('/vendor/html5-qrcode.min.js'); }
    catch (e) { await loadScript('https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js'); }
  }
  // Prefer the phone's NATIVE BarcodeDetector (Android/Chrome) — far more reliable on real 1D
  // grocery barcodes than the JS decoder; html5-qrcode falls back to the JS decoder otherwise.
  const scanConfig = () => ({ formatsToSupport: scanFormats(), experimentalFeatures: { useBarCodeDetectorIfSupported: true }, verbose: false });
  let scanNudgeT = null;
  // LIVE scan first, on every device. Reverts f85218c (26/jul), which sent iPhone straight to a
  // single photo because the JS decoder is weak per FRAME on 1D. That looked at the wrong number:
  // a live scan gets ~15 attempts/second while the user naturally closes the distance, so a
  // mediocre per-frame decoder still wins — one blurry still has exactly one chance.
  // Measured 10/ago with test/barcode-decode.test.cjs: the still path reads a sharp barcode and
  // tolerates ~8° of tilt, and FAILS on far+tilted+blurred. Neither swapping the decoder for
  // ZXing (identical 3/5) nor crop+upscale+de-rotate recovers those — the blur destroys the bars.
  // So the fix is more attempts at capture, never a smarter decode.
  // The photo path stays as the fallback (scanPhotoBtn, inside the modal) and is used
  // automatically when the camera cannot start — i.e. never worse than today.
  function startBarcodeCapture() { return startScan(); }
  function scanFormats() {
    const f = window.Html5QrcodeSupportedFormats;
    return [f.QR_CODE, f.EAN_13, f.EAN_8, f.UPC_A, f.UPC_E, f.UPC_EAN_EXTENSION, f.CODE_128, f.CODE_39, f.DATA_MATRIX];
  }
  // A scanned code can be a product barcode (digits) or a QR holding a URL/number/text.
  function onScanText(text) {
    const s = String(text || '').trim();
    if (!s) return;
    stopScan();
    const inUrl = (s.match(/(\d{8,14})/) || [])[1];      // QR/URL that embeds a GTIN
    const digits = /^\d{8,14}$/.test(s) ? s : (inUrl || s.replace(/\D/g, ''));
    if (digits && digits.length >= 8) lookupBarcode(digits);
    else { setView('clean'); lookupClean('q=' + encodeURIComponent(s), `“${s}”`); }
  }
  async function startScan() {
    el('scanModal').classList.add('open');
    el('scanStatus').textContent = t('scan_starting');
    try {
      await ensureScanner();
      scanner = new window.Html5Qrcode('reader', scanConfig());
      // Scan box scaled to the actual viewfinder so it fills the screen proportionally
      // (a wide band for barcodes, tall enough for QR) instead of a small landscape strip.
      const big = (w, h) => ({ width: Math.round(w * 0.82), height: Math.round(h * (h >= w ? 0.5 : 0.62)) });
      await scanner.start({ facingMode: 'environment' }, { fps: 12, qrbox: big, aspectRatio: undefined },
        (text) => onScanText(text),
        () => {});
      el('scanStatus').textContent = t('scan_point');
      // If a live scan hasn't landed in a few seconds, point to the more reliable photo path.
      clearTimeout(scanNudgeT);
      scanNudgeT = setTimeout(() => { const s = el('scanStatus'); if (s && el('scanModal').classList.contains('open')) s.textContent = t('scan_hint_photo'); }, 9000);
    } catch (e) {
      // Câmera ao vivo indisponível (sem permissão, navegador sem suporte): cai SOZINHO no
      // caminho da foto, que era o comportamento anterior. Assim o conserto nunca fica pior
      // que o que estava no ar — só melhor quando a câmera funciona.
      el('scanStatus').textContent = t('scan_cam');
      const f = el('scanFile'); if (f) f.click();
    }
  }
  // Read a barcode/QR from a still photo the user shoots or picks.
  async function scanFromPhoto(file) {
    if (!file) return;
    el('scanModal').classList.add('open');
    el('scanStatus').textContent = t('scan_reading');
    try {
      await ensureScanner();
      try { if (scanner) { await scanner.stop(); } } catch {}
      const fileScanner = new window.Html5Qrcode('readerFile', scanConfig());
      const text = await fileScanner.scanFile(file, false);
      try { await fileScanner.clear(); } catch {}
      onScanText(text);
    } catch (e) {
      // No barcode read → guide the user. We do NOT load the heavy on-device model here:
      // on iPhone it froze while downloading. A sharp, filled-frame retry or the name
      // search (which now returns a pick-list) are the reliable paths.
      el('scanStatus').textContent = t('scan_nofind');
      // …e abre o campo de digitar o número na hora, que é quando ela precisa dele.
      // Medido: a foto falha em código longe/torto/desfocado e NENHUM decodificador
      // recupera — sem esta saída a pessoa fica presa no corredor do mercado.
      mostrarCampoDoCodigo();
    }
  }
  // On-device SigLIP (transformers.js) — kept ONLY as the offline fallback for "Rate my
  // plate" (scanPlateLocal). Deliberately NOT used for product scanning: on iPhone it froze
  // while downloading the model, so the product path guides to retry / name-search instead.
  let foodClf = null, tfLib = null;
  async function stopScan() {
    clearTimeout(scanNudgeT);
    const row = el('scanCodeRow'); if (row) row.hidden = true;   // fecha limpo pro próximo scan
    el('scanModal').classList.remove('open');
    try { if (scanner) { await scanner.stop(); scanner.clear(); } } catch {}
    scanner = null;
  }
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }

  // Staggered card entrance plays only on an explicit view switch (see setView),
  // never on the many in-place re-renders (fav toggle, goal filter, sync) — so the
  // list stays calm. render() clears the flag; setView re-arms it after painting.
  function triggerReveal() {
    const sec = document.querySelector('.section.active');
    if (!sec || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
    sec.classList.remove('reveal');
    void sec.offsetWidth; // reflow so the animation restarts cleanly
    sec.classList.add('reveal');
  }

  function render() {
    document.querySelectorAll('.section.reveal').forEach((s) => s.classList.remove('reveal'));
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.view || (b.dataset.tab === 'saved' && (state.view === 'protocols' || state.view === 'partners'))));
    document.querySelectorAll('.section').forEach((s) => s.classList.toggle('active', s.dataset.view === state.view));
    el('accountBtn').textContent = state.user ? (state.user.name || state.user.email.split('@')[0]) : (window.t ? window.t('signin') : 'Sign in');
    el('accountBtn').classList.toggle('member', isMember());
    renderTodayHero(); renderStarted(); renderStreak(); renderToday(); renderTodayCoach(); renderDiscover(); renderWeek(); renderClean(); renderSaved(); renderPersonal(); renderProgress(); renderProtocols(); renderProtocolDays(); renderSupplements(); renderTeas(); renderCoach(); renderPartners();
  }

  function parseSwap(s) {
    const parts = String(s).split(/→|->/);
    const left = (parts[0] || '').trim();
    const right = (parts.slice(1).join('→') || '').trim();
    return { left, right: right || left };
  }
  const FRAC = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
  function qtyToNum(m) {
    m = m.trim();
    if (FRAC[m] != null) return FRAC[m];
    if (/^\d+\s+\d+\/\d+$/.test(m)) { const [w, f] = m.split(/\s+/); const [a, b] = f.split('/'); return +w + (+a) / (+b); }
    if (/^\d+\/\d+$/.test(m)) { const [a, b] = m.split('/'); return (+a) / (+b); }
    return parseFloat(m);
  }
  function numToQty(n) {
    const whole = Math.floor(n + 1e-6), rem = n - whole;
    for (const [v, g] of [[0.5, '½'], [0.25, '¼'], [0.75, '¾'], [1 / 3, '⅓'], [2 / 3, '⅔']]) if (Math.abs(rem - v) < 0.04) return whole ? whole + ' ' + g : g;
    const r = Math.round(n * 100) / 100;
    return String(r % 1 === 0 ? r : r);
  }
  function scaleIngredient(line, factor) {
    if (!factor || factor === 1) return line;
    return String(line).replace(/^\s*(\d+\s+\d+\/\d+|\d+\/\d+|\d*\.?\d+|[½¼¾⅓⅔⅛⅜⅝⅞])/, (m) => { const v = qtyToNum(m); return isNaN(v) ? m : numToQty(v * factor); });
  }
  function renderIngredients(r, applied) {
    const swaps = (r.swaps || []).map(parseSwap);
    const scale = state._scale || 1;
    el('modalIngredients').innerHTML = r.ingredients.map((ing0) => {
      const ing = scaleIngredient(ing0, scale);
      let hit = null;
      applied.forEach((idx) => {
        const sw = swaps[idx]; if (!sw || !sw.right) return;
        const key = (sw.left.split(/[^a-zA-Z]+/).filter(Boolean)[0] || '').toLowerCase();
        if (key && ing.toLowerCase().includes(key)) hit = sw;
      });
      const body = hit ? `<s>${esc(ing)}</s> <em class="swapNew">→ ${esc(hit.right)}</em>` : esc(ing);
      return `<li>${body}</li>`;
    }).join('');
  }
  function renderServings(r) {
    const box = el('modalServings'); if (!box) return;
    const scale = state._scale || 1;
    const base = parseInt(r.makes) || 0;
    const label = base ? Math.max(1, Math.round(base * scale)) + ' ' + wt('rec_serves', 'servings') : (scale + '×');
    box.innerHTML = `<button class="servBtn" data-serv="-1" aria-label="less">−</button><b>${label}</b><button class="servBtn" data-serv="1" aria-label="more">+</button>`;
  }
  async function shareThing(title, text, url) {
    try { if (navigator.share) { await navigator.share({ title, text, url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text + ' ' + url); toast(wt('shared_copied', 'Link copied — share it anywhere.')); } catch (e) { toast(url); }
  }
  function openAddWeekPicker() {
    const box = el('modalAddPicker'); if (!box) return;
    box.innerHTML = `<span class="awPickL">${wt('rec_addpick', 'Add to')}</span>` + WEEK_DAYS.map((d, i) => `<button class="awDay${i === weekTodayIdx() ? ' today' : ''}" data-addday="${i}">${wt('wd_' + d, d.slice(0, 3).toUpperCase())}</button>`).join('');
  }
  function addRecipeToDay(dayIdx) {
    const r = state.selected; if (!r || WEEK_SLOTS.indexOf(r.daypart) < 0) return;
    if (!state.week || !state.week.days) { state.week = { built: new Date().toISOString(), days: WEEK_DAYS.map(() => ({})) }; state.weekDay = weekTodayIdx(); }
    state.week.days[dayIdx][r.daypart] = r.id;
    store.week = state.week; pushWeekState(); renderWeek(); renderToday();
    el('modalAddPicker').innerHTML = '';
    const aw = el('modalAddWeek'); if (aw) { aw.removeAttribute('data-addweek'); aw.innerHTML = checkSvg + ' ' + wt('rec_added', 'Added'); setTimeout(() => { if (state.selected === r && aw) { aw.innerHTML = wt('rec_addweek', 'Add to my week'); aw.dataset.addweek = '1'; } }, 1600); }
    toast(wt('rec_added_to', 'Added to') + ' ' + wt('wd_' + WEEK_DAYS[dayIdx], WEEK_DAYS[dayIdx]) + ' · ' + wt('dp_' + r.daypart, r.daypart));
  }
  function renderSwaps(r) {
    const swaps = (r.swaps || []).map(parseSwap);
    const applied = state._swapsApplied || new Set();
    el('modalSwaps').innerHTML = swaps.map((sw, i) => sw.right && sw.right !== sw.left
      ? `<button class="swapBtn ${applied.has(i) ? 'on' : ''}" data-swap="${i}"><span class="sfrom">${esc(sw.left)}</span><i>→</i><span class="sto">${esc(sw.right)}</span></button>`
      : `<div class="swapBtn" style="cursor:default"><span class="sto">${esc(sw.left)}</span></div>`
    ).join('');
  }

  function openRecipe(id) {
    const base = RECIPES.find((x) => x.id === id); if (!base) return;
    const r = L(base);
    state.selected = r;
    logSignal('recipe', r.id); // anonymous: which recipe drew interest

    const locked = r.level === 'club' && !isMember();
    const mi = el('modalImg'); mi.src = r.image; mi.alt = r.title;
    mi.onerror = () => {
      mi.onerror = null;
      const ch = esc((r.title[0] || 'H').toUpperCase());
      mi.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1a4e34"/><stop offset="1" stop-color="#0e2a1d"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><text x="320" y="238" font-family="Georgia,serif" font-size="150" fill="#d8b46a" fill-opacity="0.85" text-anchor="middle">${ch}</text></svg>`);
    };
    const dpLabel = r.daypart && window.t ? window.t('dp_' + r.daypart) : (r.daypart ? r.daypart[0].toUpperCase() + r.daypart.slice(1) : '');
    el('modalTag').textContent = [dpLabel, r.goals[0], `makes ${r.makes}`].filter(Boolean).join(' · ');
    el('modalTitle').textContent = r.title;
    el('modalDesc').textContent = r.desc;
    el('modalTags').innerHTML = r.tags.map((t) => `<span>${esc(t)}</span>`).join('');
    el('modalMacros').innerHTML = macroBar(r.macros);
    const q = recipeQuality(base);
    el('modalQuality').innerHTML = `<span class="qdot" style="background:${q.band.color}"></span><b style="color:${q.band.color}">Quality ${q.score}</b><span>${q.band.label} · quality of calories, not just the count</span>`;
    el('modalWhy').textContent = r.why;
    if (locked) {
      el('modalLocked').style.display = 'block';
      el('modalDetail').style.display = 'none';
    } else {
      el('modalLocked').style.display = 'none';
      el('modalDetail').style.display = 'block';
      state._swapsApplied = new Set();
      state._scale = 1;
      renderServings(r);
      renderIngredients(r, state._swapsApplied);
      const sw = el('modalStepsWrap');
      if (Array.isArray(r.steps) && r.steps.length) { el('modalSteps').innerHTML = r.steps.map((x) => `<li>${esc(x)}</li>`).join(''); sw.style.display = 'block'; }
      else sw.style.display = 'none';
      el('modalShop').innerHTML = shopBlock(base);
      renderSwaps(r);
    }
    el('modalFav').textContent = isFav(r.id) ? 'Remove favorite' : 'Save favorite';
    const aw = el('modalAddWeek');
    if (aw) { if (WEEK_SLOTS.indexOf(r.daypart) >= 0 && !locked) { aw.style.display = ''; aw.innerHTML = wt('rec_addweek', 'Add to my week'); aw.dataset.addweek = '1'; } else { aw.style.display = 'none'; } }
    const sh = el('modalShare'); if (sh) sh.innerHTML = wt('rec_share', 'Share');
    el('recipeModal').classList.add('open');
  }
  function closeModal() { el('recipeModal').classList.remove('open'); }

  /* --------------------------------- events -------------------------------- */
  function setView(v) { state.view = v; window.scrollTo({ top: 0, behavior: 'smooth' }); render(); triggerReveal(); }

  document.addEventListener('click', (e) => {
    const t = e.target;
    const shopLink = t.closest('[data-shop]'); if (shopLink) fireEvent('shop', shopLink.dataset.shop); // affiliate intent; let the link open normally
    if (t.closest('[data-clean-retry]')) { const c = state._lastClean; if (c) lookupClean(c.query, c.label, c.term); return; }
    const pickEl = t.closest('[data-pickcode]'); if (pickEl) return lookupClean('barcode=' + encodeURIComponent(pickEl.dataset.pickcode), pickEl.dataset.pickname || '', pickEl.dataset.pickname || '');
    const cAsk = t.closest('[data-coachask]'); if (cAsk) return sendCoach(cAsk.dataset.coachask);
    const cTea = t.closest('[data-coachtea]'); if (cTea) { setView('protocols'); setTimeout(() => { const tl = el('teaList'); if (tl) tl.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 140); return; }
    const cSignin = t.closest('[data-coachsignin]'); if (cSignin) return openAuth('coach');
    const oDot = t.closest('[data-onbdot]'); if (oDot) return onbGo(+oDot.dataset.onbdot);
    // Tap reaction on selection matches the established ciMeal/ciEnergy idiom (burst+haptic
    // only fires on the positive "turning on" action, never on deselect) — see burst() usage
    // just below in the ci* handlers; onboarding chips were the one selection surface in the
    // app still silent on tap (v99 Be Our Guest pass).
    const oGoal = t.closest('[data-onbgoal]'); if (oGoal) { const id = oGoal.dataset.onbgoal; const adding = !onbSel.goals.has(id); adding ? onbSel.goals.add(id) : onbSel.goals.delete(id); oGoal.classList.toggle('on', adding); if (adding) { burst(oGoal); haptic(8); } return; }
    const oEn = t.closest('[data-onbenergy]'); if (oEn) { onbSel.energy = +oEn.dataset.onbenergy; document.querySelectorAll('[data-onbenergy]').forEach((b) => b.classList.toggle('on', b === oEn)); burst(oEn); haptic(8); return; }
    const oFin = t.closest('[data-onbfinish]'); if (oFin) return onbFinish(oFin.dataset.onbfinish);
    const oGo = t.closest('[data-onbgo]'); if (oGo) { const v = oGo.dataset.onbgo; onbSave(); closeOnb(true); if (v === 'auth') return openAuth('onboard'); return setView(v); }
    const ciNext = t.closest('[data-cinext]'); if (ciNext) { burst(ciNext); haptic(8); ciAdvance(220); return; }
    // lapse()'s "reduce the ask" CTA — skip straight to the meals slide (past energy/water)
    // instead of the full check-in, since the whole point is asking for LESS today.
    const ciJump = t.closest('[data-cijump]'); if (ciJump) {
      burst(ciJump); haptic(8);
      const idx = ciStepsCache.indexOf(ciJump.dataset.cijump);
      setTimeout(() => ciGo(idx >= 0 ? idx : ciIdx + 1), 220);
      return;
    }
    const ciEn = t.closest('[data-cienergy]'); if (ciEn) {
      burst(ciEn); haptic(8);
      setLog({ energy: ciEn.dataset.cienergy });
      renderToday();
      document.querySelectorAll('#ciTrack [data-cienergy]').forEach((b) => b.classList.toggle('on', b === ciEn));
      ciAdvance();
      return;
    }
    const ciWa = t.closest('[data-ciwater]'); if (ciWa) {
      burst(ciWa); haptic(8);
      const w = (state.log[todayKey()] || {}).water || 0;
      setLog({ water: Math.min(20, w + 1) });
      renderToday();
      const n = el('ciCupN'); if (n) n.textContent = String(w + 1);
      ciAdvance();
      return;
    }
    const ciMe = t.closest('[data-cimeal]'); if (ciMe) {
      const s = ciMe.dataset.cimeal; const cur = (state.log[todayKey()] || {}).meals || {};
      const turningOn = !cur[s];
      if (turningOn) { burst(ciMe); haptic(8); }
      setLog({ meals: Object.assign({}, cur, { [s]: !cur[s] }) });
      renderToday();
      ciMe.classList.toggle('on', turningOn); // multi-select — no auto-advance, the Continue button ends this screen
      return;
    }
    const tab = t.closest('[data-tab]'); if (tab) return setView(tab.dataset.tab);
    const goalsT = t.closest('[data-goalstoggle]'); if (goalsT) { state._goalsOpen = !state._goalsOpen; return renderDiscover(); }
    const goal = t.closest('[data-goal]'); if (goal) { state.goal = goal.dataset.goal; return renderDiscover(); }
    const dpc = t.closest('[data-daypart]'); if (dpc) { state.daypart = dpc.dataset.daypart; return renderDiscover(); }
    const swBtn = t.closest('[data-swap]'); if (swBtn) { const i = +swBtn.dataset.swap; const s = state._swapsApplied || (state._swapsApplied = new Set()); s.has(i) ? s.delete(i) : s.add(i); const r = state.selected; if (r) { renderIngredients(r, s); renderSwaps(r); } return; }
    const serv = t.closest('[data-serv]'); if (serv) { state._scale = Math.max(0.5, Math.min(4, (state._scale || 1) + (+serv.dataset.serv) * 0.5)); const r = state.selected; if (r) { renderServings(r); renderIngredients(r, state._swapsApplied || new Set()); } return; }
    if (t.closest('[data-addweek]')) return openAddWeekPicker();
    const addd = t.closest('[data-addday]'); if (addd) return addRecipeToDay(+addd.dataset.addday);
    if (t.closest('#modalShare')) { const r = state.selected; if (r) shareThing(r.title, wt('rec_share_text', "A HLC recipe you'll love") + ': ' + r.title, location.origin + '/?r=' + encodeURIComponent(r.id)); return; }
    const fav = t.closest('[data-fav]'); if (fav) { e.stopPropagation(); const adding = !isFav(fav.dataset.fav); if (adding) { burst(fav); haptic(8); } return toggleFav(fav.dataset.fav); }
    if (t.closest('[data-oura-connect]')) { (async () => { try { const r = await api('/api/oura/connect'); if (r && r.url) location.href = r.url; else toast(wt('oura_soon', 'Oura connect is not available yet.')); } catch (e) { toast(wt('oura_err', "Couldn't start Oura connect.")); } })(); return; }
    if (t.closest('[data-oura-disconnect]')) { (async () => { try { await api('/api/oura', { method: 'DELETE' }); state.oura = null; renderWearables(); toast(wt('oura_off', 'Oura disconnected.')); } catch (e) {} })(); return; }
    if (t.closest('[data-startskip]')) { try { localStorage.setItem('hlc:started', '1'); } catch (e) {} return renderStarted(); }
    const stStep = t.closest('[data-startstep]'); if (stStep) {
      const v = stStep.dataset.startstep;
      if (v === 'week') { if (!state.week) generateWeek(); else { const w = el('weekCard'); if (w) w.scrollIntoView({ behavior: 'smooth', block: 'start' }); } renderStarted(); return; }
      if (v === 'log') { const tc = el('todayCard'); if (tc) tc.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (v === 'coach') { return setView('coach'); }
      return;
    }
    const tMeal = t.closest('[data-tmeal]'); if (tMeal) {
      const s = tMeal.dataset.tmeal; const cur = (state.log[todayKey()] || {}).meals || {};
      const turningOn = !cur[s]; const wasFull = dayFullyLogged(todayKey());
      // Burst/haptic BEFORE the re-render — after renderToday() replaces the card's
      // innerHTML, `tMeal` is a detached node and getBoundingClientRect() would return
      // an all-zero rect (burst would fire at the top-left corner instead of the tap).
      if (turningOn) { burst(tMeal); haptic(10); }
      const proteinBefore = proteinConsumedToday(); const target = proteinTarget();
      setLog({ meals: Object.assign({}, cur, { [s]: !cur[s] }) });
      renderToday();
      checkDayCelebration(wasFull);
      // The protein bar is meant to feel ALIVE, not a static number — a small burst the
      // moment checking off a meal crosses the target, tying the action to the reward.
      if (target && proteinBefore < target.lo && proteinConsumedToday() >= target.lo) {
        const bar = document.querySelector('.tProteinBar'); if (bar) { burst(bar); haptic([10, 30, 10]); }
      }
      return;
    }
    const tEn = t.closest('[data-tenergy]'); if (tEn) {
      const wasFull = dayFullyLogged(todayKey());
      burst(tEn); haptic(8);
      setLog({ energy: tEn.dataset.tenergy });
      renderToday();
      checkDayCelebration(wasFull);
      return;
    }
    const tW = t.closest('[data-twater]'); if (tW) {
      const wasFull = dayFullyLogged(todayKey());
      const w = (state.log[todayKey()] || {}).water || 0; const delta = +tW.dataset.twater;
      if (delta > 0) { burst(tW); haptic(8); }
      setLog({ water: Math.max(0, Math.min(20, w + delta)) });
      renderToday();
      checkDayCelebration(wasFull);
      return;
    }
    if (t.closest('[data-weekgen]')) return generateWeek();
    const wday = t.closest('[data-wday]'); if (wday) { state.weekDay = +wday.dataset.wday; return renderWeek(); }
    const wsw = t.closest('[data-wswap]'); if (wsw) { const [di, sl] = wsw.dataset.wswap.split(':'); return swapWeekSlot(+di, sl); }
    if (t.closest('[data-weekgrocery]')) return openGrocery();
    if (t.closest('[data-grocery-close]')) return closeGrocery();
    if (t.closest('[data-weekscan]')) { closeGrocery(); return setView('clean'); }
    if (t.closest('[data-weekgoto]')) { setView('discover'); setTimeout(() => { const w = el('weekCard'); if (w) w.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 140); return; }
    const open = t.closest('[data-open]'); if (open) return openRecipe(open.dataset.open);
    const plan = t.closest('[data-plan]'); if (plan) return joinClub(plan.dataset.plan);
    const buy = t.closest('[data-buy]'); if (buy) return buyProtocol(buy.dataset.buy);
    const dl = t.closest('[data-dl]'); if (dl) { const [f, ti] = dl.dataset.dl.split('::'); return downloadPaid(f, ti); }
    const aval = t.closest('[data-aval]'); if (aval) { assessDraft[aval.closest('[data-akey]').dataset.akey] = +aval.dataset.aval; return renderAssessment(); }
    const agoal = t.closest('[data-agoal]'); if (agoal) { const g = agoal.dataset.agoal; assessDraft.goals.has(g) ? assessDraft.goals.delete(g) : assessDraft.goals.add(g); return renderAssessment(); }
    if (t.closest('#wellStart') || t.closest('[data-assess]')) return openAssessment();
    if (t.closest('[data-tunit]')) return setWeightUnit(currentUnit() === 'kg' ? 'lb' : 'kg');
    // Outbound Fullscript click: count it (anonymous, the placement key only) and let the
    // anchor navigate normally — no preventDefault, so the link still opens.
    const fsClk = t.closest('[data-fsclick]'); if (fsClk) { logSignal('fullscript', fsClk.dataset.fsclick); return; }
    if (t.closest('[data-proteinfocus]')) { const wIn = el('tWeightIn'); if (wIn) { wIn.scrollIntoView({ behavior: 'smooth', block: 'center' }); wIn.focus(); } return; }
    if (t.closest('[data-cycletoggle]')) {
      const c = store.cycle; c.enabled = !c.enabled; c.updatedAt = new Date().toISOString(); store.cycle = c;
      renderPersonal(); renderToday(); return;
    }
    const condT = t.closest('[data-condtoggle]'); if (condT) {
      const id = condT.dataset.condtoggle; const c = store.conditions;
      const items = c.items || [];
      const idx = items.findIndex((i) => i.id === id);
      if (idx >= 0) items.splice(idx, 1); else items.push({ id });
      c.items = items; c.updatedAt = new Date().toISOString(); store.conditions = c;
      renderPersonal(); renderToday(); renderTodayCoach(); return;
    }
    if (t.closest('[data-condother]')) {
      const inp = el('condOther'); if (!inp) return;
      const label = inp.value.trim().slice(0, 40);
      const c = store.conditions; const items = (c.items || []).filter((i) => i.id !== 'other');
      if (label) items.push({ id: 'other', label });
      c.items = items; c.updatedAt = new Date().toISOString(); store.conditions = c;
      inp.value = '';
      renderPersonal(); renderToday(); renderTodayCoach();
      if (label) toast(wt('cond_added', 'Added.'));
      return;
    }
  });

  el('accountBtn').onclick = () => { if (loggedIn()) openAccount(); else openAuth(); };
  let searchSignalT;
  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'tWeightIn') { const v = parseFloat(e.target.value); setLog({ weight: isNaN(v) ? undefined : v }); renderToday(); }
    if (e.target && e.target.id === 'cycleStart') { const c = store.cycle; c.startISO = e.target.value || null; c.updatedAt = new Date().toISOString(); store.cycle = c; renderToday(); }
    if (e.target && e.target.id === 'cycleLen') { const c = store.cycle; const n = parseInt(e.target.value, 10); c.lenDays = (n >= 18 && n <= 45) ? n : 28; c.updatedAt = new Date().toISOString(); store.cycle = c; renderToday(); }
  });
  el('searchInput').oninput = (e) => {
    state.query = e.target.value; renderDiscover();
    // Debounced so we log the settled term (a topic), not every keystroke. Anonymous, no PII.
    clearTimeout(searchSignalT);
    const term = e.target.value.trim().toLowerCase();
    if (term.length >= 3) searchSignalT = setTimeout(() => logSignal('search', term), 900);
  };
  el('cleanSearch').onclick = runCleanCheck;
  el('cleanInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runCleanCheck(); });
  el('cleanScanBtn').onclick = startBarcodeCapture;
  el('ccTabProduct').onclick = () => setCleanMode('product');
  el('ccTabPlate').onclick = () => setCleanMode('plate');
  el('plateInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { addPlateFood(e.target.value); e.target.value = ''; } });
  el('platePhotoBtn').onclick = () => el('plateFile').click();
  el('plateFile').onchange = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; scanPlate(f); };
  el('scanClose').onclick = stopScan;
  el('scanPhotoBtn').onclick = () => el('scanFile').click();
  el('scanCodeBtn').onclick = mostrarCampoDoCodigo;
  el('scanCodeGo').onclick = buscarCodigoDigitado;
  el('scanCodeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') buscarCodigoDigitado(); });
  el('scanFile').onchange = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; scanFromPhoto(f); };
  el('scanTypeBtn').onclick = () => { stopScan(); setView('clean'); const i = el('cleanInput'); if (i) setTimeout(() => i.focus(), 50); };
  if (el('coachSend')) el('coachSend').onclick = () => sendCoach(el('coachInput').value);
  if (el('coachInput')) {
    const ci = el('coachInput');
    ci.addEventListener('input', () => coachAutoGrow(ci));
    ci.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCoach(ci.value); } });
  }
  if (el('langBtn')) el('langBtn').onclick = () => { if (window.HLCi18n) window.HLCi18n.openPicker(); };
  window.addEventListener('langchange', () => { const go = () => { try { render(); maybeOnboard(); } catch (e) {} }; if (curLang() !== 'en' && !window.HLC_I18N) loadRecipeI18n().then(go); else go(); });
  el('authSend').onclick = requestCode;
  el('authVerify').onclick = verifyCode;
  el('authClose').onclick = closeAuth;
  el('authBack').onclick = () => showAuthStep('email');
  el('closeModal').onclick = closeModal;
  el('recipeModal').onclick = (e) => { if (e.target.id === 'recipeModal') closeModal(); };
  el('modalFav').onclick = () => { if (state.selected) { toggleFav(state.selected.id); el('modalFav').textContent = isFav(state.selected.id) ? 'Remove favorite' : 'Save favorite'; } };
  el('modalJoin').onclick = () => { closeModal(); setView('protocols'); };
  el('authEmail').addEventListener('keydown', (e) => { if (e.key === 'Enter') requestCode(); });
  el('authCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') verifyCode(); });
  el('assessSave').onclick = saveAssessmentFlow;
  el('assessClose').onclick = closeAssess;
  el('payGo').onclick = payNow;
  el('payClose').onclick = closePay;
  el('payModal').onclick = (e) => { if (e.target.id === 'payModal') closePay(); };
  el('assessModal').onclick = (e) => { if (e.target.id === 'assessModal') closeAssess(); };

  function openAccount() {
    const member = isMember();
    el('accountSheet').innerHTML = `
      <div class="sheetTop"><div><div class="eyebrow">Account</div><h2>${esc(state.user.email)}</h2></div><button class="close" id="accClose">×</button></div>
      <p class="accStatus ${member ? 'on' : ''}">${member ? '✦ HLC Club member — all access' : 'Free account · not a member yet'}</p>
      ${member ? '' : '<button class="btn fill" id="accJoin">See membership</button>'}
      ${isAdmin() ? '<a class="btn fill" href="/admin.html" style="text-decoration:none">✦ Command Center (owner)</a>' : ''}
      <div id="accWearables"></div>
      <button class="btn em" id="accHowto">${window.t('howto')}</button>
      <button class="btn ghost" id="accOut">Sign out</button>
      <button class="accDelete" id="accDelete">Delete my account & data</button>`;
    el('accountModal').classList.add('open');
    el('accClose').onclick = () => el('accountModal').classList.remove('open');
    if (el('accJoin')) el('accJoin').onclick = () => { el('accountModal').classList.remove('open'); setView('protocols'); };
    if (el('accHowto')) el('accHowto').onclick = () => { el('accountModal').classList.remove('open'); openOnb(true); };
    el('accOut').onclick = () => { el('accountModal').classList.remove('open'); signOut(); };
    el('accDelete').onclick = deleteMyAccount;
    renderWearables();
  }
  async function renderWearables() {
    const box = el('accWearables'); if (!box) return;
    let st; try { st = await api('/api/oura/status'); } catch (e) { box.innerHTML = ''; return; }
    if (!st || !st.configured) { box.innerHTML = ''; return; } // hidden until Oura app is registered
    box.innerHTML = st.connected
      ? `<div class="wearRow on"><span>${ouraSvg}<b>${wt('oura_connected', 'Oura Ring connected')}</b></span><button class="wearBtn" data-oura-disconnect>${wt('oura_disconnect', 'Disconnect')}</button></div>`
      : `<button class="btn em wearConnect" data-oura-connect>${ouraSvg}<span>${wt('oura_connect', 'Connect your Oura Ring')}</span></button>`;
  }
  async function deleteMyAccount() {
    if (!loggedIn()) return;
    if (!confirm('Permanently delete your account and all your data (favorites, wellness check-in, membership)? This cannot be undone.')) return;
    try {
      await api('/api/account', { method: 'DELETE' });
      el('accountModal').classList.remove('open');
      try { localStorage.removeItem('hlc:favorites'); localStorage.removeItem('hlc:cleanhist'); } catch {}
      signOut();
      toast('Your account and data have been deleted.');
    } catch (e) {
      toast('Could not delete right now — try again, or email info@healthyfoodrecipesclub.com.');
    }
  }
  el('accountModal').onclick = (e) => { if (e.target.id === 'accountModal') el('accountModal').classList.remove('open'); };

  /* ----------------------------- first-run tutorial ------------------------ */
  // A skippable, replayable walkthrough of every superpower (Scan · Coach · Recipes ·
  // Rituals) ending in a clear "start free" choice. Shows once, after a language is
  // chosen; replay from Account. Uses window.t so it follows the chosen language.
  const ONB_KEY = 'hlc:onboarded';
  const tr = (k) => (window.t ? window.t(k) : k);
  const ONB_SCAN = '<svg class="onbIcon" viewBox="0 0 24 24"><path d="M4 7V5a1 1 0 011-1h2M17 4h2a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-2M7 20H5a1 1 0 01-1-1v-2M4 12h16" stroke-linecap="round"/></svg>';
  const ONB_COACH = '<span class="onbCoachDot"><svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 01-10.9 6.7L4 19.5l1.3-4.1A7.5 7.5 0 1120 11.5z" stroke-linejoin="round"/><path d="M9 11h6M9 13.6h4" stroke-linecap="round"/></svg></span>';
  const ONB_TEA = '<svg class="onbIcon" viewBox="0 0 24 24"><path d="M5 10h11a3 3 0 010 6h-1M5 10v5a4 4 0 004 4h2a4 4 0 004-4M8 4v2M11 4v2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ONB_PLAN = '<svg class="onbIcon" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 9.5h16M8 3v4M16 3v4" stroke-linecap="round"/></svg>';
  const ONB_TRACK = '<svg class="onbIcon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M8.4 12.2l2.4 2.4 4.7-5.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ONB_SPARK = '<svg viewBox="0 0 24 24"><path d="M12 2l1.8 5.6a4 4 0 002.6 2.6L22 12l-5.6 1.8a4 4 0 00-2.6 2.6L12 22l-1.8-5.6a4 4 0 00-2.6-2.6L2 12l5.6-1.8a4 4 0 002.6-2.6L12 2z" stroke-linejoin="round"/></svg>';
  // A short, personalized journey (not a passive slideshow): welcome -> pick goals ->
  // energy -> a tailored "starting point" reveal with a real recipe. Selections seed the
  // same assessment the rest of the app already reads (Discover tuning, Coach context).
  const ONB_GOALS = [
    ['More energy', 'onbg_energy', '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" stroke-linejoin="round"/></svg>'],
    ['Better sleep', 'onbg_sleep', '<svg viewBox="0 0 24 24"><path d="M20 13.5A7.5 7.5 0 019.5 4 7.5 7.5 0 1020 13.5z" stroke-linejoin="round"/></svg>'],
    ['Less bloating', 'onbg_bloat', '<svg viewBox="0 0 24 24"><path d="M12 3c3.5 3 6 6 6 9.5A6 6 0 016 12.5C6 9 8.5 6 12 3z" stroke-linejoin="round"/></svg>'],
    ['Less inflammation', 'onbg_inflam', '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.2-2.9 7.6-7 8.8-4.1-1.2-7-4.6-7-8.8V6l7-3z" stroke-linejoin="round"/></svg>'],
    ['Sweet cravings', 'onbg_crave', '<svg viewBox="0 0 24 24"><path d="M12 20s-6.5-4-8.5-8.2C1.9 8.4 3.6 5.5 6.6 5.5c1.8 0 3 1 5.4 3 2.4-2 3.6-3 5.4-3 3 0 4.7 2.9 3.1 6.3C18.5 16 12 20 12 20z" stroke-linejoin="round"/></svg>'],
    ['Clearer mind', 'onbg_focus', '<svg viewBox="0 0 24 24"><path d="M12 3a5 5 0 015 5c0 1.6-.8 2.7-1.7 3.7-.7.8-1.3 1.5-1.3 2.8v.5H10v-.5c0-1.3-.6-2-1.3-2.8C7.8 10.7 7 9.6 7 8a5 5 0 015-5z" stroke-linejoin="round"/><path d="M10 19h4M10.5 21h3" stroke-linecap="round"/></svg>'],
    ['Athletic performance', 'onbg_athletic', '<svg viewBox="0 0 24 24"><path d="M4 9v6M2 10v4M20 9v6M22 10v4M7 12h10" stroke-linecap="round"/><path d="M6 9v6a1 1 0 001 1h1a1 1 0 001-1V9a1 1 0 00-1-1H7a1 1 0 00-1 1zM15 9v6a1 1 0 001 1h1a1 1 0 001-1V9a1 1 0 00-1-1h-1a1 1 0 00-1 1z" stroke-linejoin="round"/></svg>']
  ];
  const ONB_COUNT = 4; // welcome, goals, energy, reveal
  const onbSel = { goals: new Set(), energy: 0 };
  let onbIdx = 0;
  // "Be Our Guest" welcome (v99): a real, time-aware greeting beat lands between the icon and
  // the brand eyebrow — the household noticing you've arrived, not a static badge. Own tiny
  // helper (not a reuse of the check-in modal's greetingPeriod/greetingText) — onboarding and
  // the daily check-in are deliberately separate systems (see the check-in section header
  // below) and each already computes its own hour-bucket locally (onbTimeDaypart does the
  // same for the reveal's recipe pick); this mirrors that existing precedent.
  function onbGreetKey() { const h = new Date().getHours(); return h < 12 ? 'onb_greet_morning' : h < 18 ? 'onb_greet_afternoon' : 'onb_greet_evening'; }
  function onbSlideWelcome() {
    return `<div class="onbSlide"><div class="onbArt onbGlow onbUp" style="--d:60ms"><span class="onbMark">H</span></div>` +
      `<p class="onbWelcome onbUp" style="--d:190ms">${esc(tr(onbGreetKey()))}</p>` +
      `<div class="onbEb onbUp" style="--d:300ms">${esc(tr('onb1_eyebrow'))}</div>` +
      `<h2 class="onbH serif onbUp" style="--d:390ms">${esc(tr('onb1_h'))}</h2>` +
      `<p class="onbP onbUp" style="--d:490ms">${esc(tr('onb1_p'))}</p></div>`;
  }
  function onbSlideGoals() {
    // Each card gets its own cascading beat (mirrors ciSlideMeals' per-row stagger) instead of
    // the whole grid popping in as one block — matches how the check-in modal already staggers
    // its own repeated-item lists.
    const cards = ONB_GOALS.map(([id, key, icon], i) =>
      `<button class="onbGoal onbUp${onbSel.goals.has(id) ? ' on' : ''}" style="--d:${260 + i * 35}ms" data-onbgoal="${esc(id)}"><span class="onbGoalIco">${icon}</span><span class="onbGoalTx">${esc(tr(key))}</span><span class="onbGoalTick">✓</span></button>`).join('');
    return `<div class="onbSlide onbPick"><div class="onbEb onbUp" style="--d:40ms">${esc(tr('onb_goals_eyebrow'))}</div>` +
      `<h2 class="onbH serif onbUp" style="--d:110ms">${esc(tr('onb_goals_h'))}</h2>` +
      `<p class="onbP onbUp" style="--d:180ms">${esc(tr('onb_goals_p'))}</p>` +
      `<div class="onbGoals">${cards}</div></div>`;
  }
  function onbSlideEnergy() {
    const opts = [['low', 2], ['ok', 3], ['great', 5]];
    // Semantic class (low/ok/great) alongside the numeric data-onbenergy value so CSS can
    // color each option by what it MEANS (matches ciEnergy's coral/gold/emerald scheme) rather
    // than every option turning the same "selected" emerald regardless of choice; per-chip
    // stagger mirrors ciSlideEnergy's `140 + i*80` idiom.
    const chips = opts.map(([k, v], i) =>
      `<button class="onbEnergy ${k} onbUp${onbSel.energy === v ? ' on' : ''}" style="--d:${210 + i * 90}ms" data-onbenergy="${v}">${esc(tr('onb_energy_' + k))}</button>`).join('');
    return `<div class="onbSlide"><div class="onbEb onbUp" style="--d:40ms">${esc(tr('onb_energy_eyebrow'))}</div>` +
      `<h2 class="onbH serif onbUp" style="--d:110ms">${esc(tr('onb_energy_h'))}</h2>` +
      `<div class="onbEnergies">${chips}</div></div>`;
  }
  function onbGoalLabel(id) { const g = ONB_GOALS.find((x) => x[0] === id); return g ? tr(g[1]) : id; }
  // First Meaningful Win (ADR §2 #1) — honest signals only, no fabricated cook-time claim
  // (recipes.js has no `minutes` field and no honest derivable proxy — ADR §0.2). Prefers,
  // in order: goal match (tunedGoals), a daypart that fits RIGHT NOW, then the SIMPLEST match
  // (fewest ingredients — a real, derivable proxy for "easy", unlike step-count which is
  // near-constant per daypart) — never a guessed number of minutes.
  function onbTimeDaypart() { const h = new Date().getHours(); return h < 11 ? 'breakfast' : h < 16 ? 'lunch' : 'dinner'; }
  function onbPickRecipe() {
    const rg = [...new Set([...onbSel.goals].flatMap((g) => WGOAL_MAP[g] || []))];
    // recipes.js now carries a real, human-derived `minutes` per recipe (grounded in each
    // recipe's actual steps, never a blind guess) — prefer that honest signal for "fastest
    // win"; ingredient count stays as the fallback for the rare case minutes is absent.
    const bySimplicity = (arr) => [...arr].sort((a, b) => (a.minutes ?? (a.ingredients || []).length * 3) - (b.minutes ?? (b.ingredients || []).length * 3));
    const dp = onbTimeDaypart();
    let pool = RECIPES.filter((r) => (r.daypart || '') === dp && r.image);
    let tuned = pool.filter((r) => (r.goals || []).some((g) => rg.includes(g)));
    if (!tuned.length) tuned = pool; // still respects "right now", even without a goal match
    if (!tuned.length) tuned = RECIPES.filter((r) => (r.daypart || '') !== 'dessert' && r.image && (r.goals || []).some((g) => rg.includes(g)));
    if (!tuned.length) tuned = RECIPES.filter((r) => (r.daypart || '') !== 'dessert' && r.image);
    const pick = bySimplicity(tuned)[0] || RECIPES.find((r) => (r.daypart || '') === 'breakfast' && r.image) || RECIPES.find((r) => r.image) || RECIPES[0];
    return pick ? L(pick) : null;
  }
  function onbRenderReveal() {
    const host = el('onbReveal'); if (!host) return;
    const labels = [...onbSel.goals].slice(0, 2).map(onbGoalLabel);
    const goalLine = labels.length ? tr('onb_rev_goals').replace('{goals}', labels.join(' · ')) : tr('onb_rev_generic');
    const r = onbPickRecipe();
    // minutes is now real (recipes.js, grounded in each recipe's actual steps — see
    // scratchpad/add-minutes.cjs for the derivation) — lead with it, it's the exact
    // claim the First Win flow was designed around ("ready in N min").
    const timeLine = r && typeof r.minutes === 'number' ? `${r.minutes} ${wt('recipe_min', 'min')} · ` : '';
    // "Dinner is served" — the card's kicker names the SPECIFIC reason this recipe was chosen
    // (their own first goal, quoted back) instead of the generic "your first recipe" label,
    // whenever a goal was actually picked; falls back to the generic label for a guest who
    // skipped the goals slide (onbSel.goals empty — nothing to point back to).
    const kicker = labels.length ? tr('onb_rev_because').replace('{goal}', labels[0]) : tr('onb_rev_first');
    // --d:560ms (vs. the 220ms the paragraph above lands at) is the anticipation beat — a
    // deliberate pause before the card, not another element in the same breath — and its own
    // .onbRecipeUp entrance (CSS) is more pronounced than the standard .onbUp fade. The image
    // fades in on its own `load` (opacity handled in CSS) rather than popping the instant the
    // network resolves — "the image loading with intent" per the brief.
    const rec = r ? `<button class="onbRecipe onbUp" style="--d:560ms" data-onbfinish="${esc(r.id)}"><span class="onbRecipeImg"><img src="${r.image}" alt="" onload="this.style.opacity=1" onerror="this.closest('.onbRecipeImg').classList.add('noimg');this.remove()"></span><span class="onbRecipeTx"><small>${esc(kicker)}</small><b>${esc(r.title)}</b><span class="onbRecipeMeta">${timeLine}${r.macros.kcal} kcal · ${esc((r.goals || []).slice(0, 2).join(' · '))}</span></span><span class="onbRecipeGo">→</span></button>` : '';
    host.innerHTML =
      `<div class="onbRevBadge onbUp" style="--d:0ms">${ONB_SPARK}</div>` +
      `<div class="onbEb onbUp" style="--d:90ms">${esc(tr('onb_rev_eyebrow'))}</div>` +
      `<h2 class="onbH serif onbUp" style="--d:160ms">${esc(tr('onb_rev_h'))}</h2>` +
      `<p class="onbP onbUp" style="--d:220ms">${esc(goalLine)}</p>` + rec +
      `<div class="onbCoachHi onbUp" style="--d:780ms">${ONB_COACH}<span>${esc(tr('onb_rev_coach'))}</span></div>` +
      `<div class="onbActions onbUp" style="--d:900ms"><button class="btn fill" data-onbfinish="${r ? esc(r.id) : ''}">${esc(tr('onb_rev_cta'))}</button>` +
      `<button class="onbSignin" data-onbgo="auth">${esc(tr('onb_have_account'))}</button></div>`;
  }
  function buildOnb() {
    if (el('onbModal')) return;
    const slides = onbSlideWelcome() + onbSlideGoals() + onbSlideEnergy() + '<div class="onbSlide onbReveal" id="onbReveal"></div>';
    const dots = Array.from({ length: ONB_COUNT }, (_, i) => `<span class="onbDot${i === 0 ? ' on' : ''}" data-onbdot="${i}"></span>`).join('');
    const m = document.createElement('div');
    m.className = 'onb'; m.id = 'onbModal'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'HLC Club welcome');
    m.innerHTML = `<div class="onbCard"><button class="onbSkip" id="onbSkip">${esc(tr('onb_skip'))}</button>` +
      `<div class="onbViewport"><div class="onbTrack" id="onbTrack">${slides}</div></div>` +
      `<div class="onbDots">${dots}</div><button class="btn fill onbNext" id="onbNext">${esc(tr('onb_next'))}</button></div>`;
    document.body.appendChild(m);
    el('onbSkip').onclick = () => { onbSave(); closeOnb(true); };
    el('onbNext').onclick = () => onbGo(onbIdx + 1);
    const vp = m.querySelector('.onbViewport'); let sx = 0, sy = 0;
    vp.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    vp.addEventListener('touchend', (e) => { const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) onbGo(onbIdx + (dx < 0 ? 1 : -1)); });
  }
  function onbGo(i) {
    onbIdx = Math.max(0, Math.min(ONB_COUNT - 1, i));
    if (onbIdx === ONB_COUNT - 1) onbRenderReveal();
    const track = el('onbTrack'); if (track) track.style.transform = `translateX(${-onbIdx * 100}%)`;
    document.querySelectorAll('#onbTrack .onbSlide').forEach((s, idx) => s.classList.toggle('onbShown', idx === onbIdx));
    document.querySelectorAll('[data-onbdot]').forEach((d, idx) => d.classList.toggle('on', idx === onbIdx));
    const nx = el('onbNext'); if (!nx) return; const last = onbIdx === ONB_COUNT - 1;
    nx.style.display = last ? 'none' : 'block';
    nx.textContent = onbIdx === ONB_COUNT - 2 ? tr('onb_reveal_btn') : tr('onb_next');
  }
  async function onbSave() {
    if (!onbSel.goals.size && !onbSel.energy) return;
    const payload = { energy: onbSel.energy || 0, sleep: 0, focus: 0, digestion: 0, inflammation: 0, goals: [...onbSel.goals] };
    state.assessment = payload; // personalize immediately, even for a guest before sign-in
    try { localStorage.setItem('hlc:assess', JSON.stringify(payload)); } catch (e) {}
    try { const d = await api('/api/assessment', { method: 'POST', body: payload }); if (d && d.assessment) state.assessment = d.assessment; } catch (e) {}
  }
  function onbFinish(id) {
    onbSave(); closeOnb(true); setView('discover');
    if (id) { try { openRecipe(id); } catch (e) {} }
  }
  function openOnb(force) {
    if (!force && localStorage.getItem(ONB_KEY)) return;
    if (!(window.HLCi18n && HLCi18n.getLang())) return; // wait for an explicit language choice
    if (force) { onbSel.goals.clear(); onbSel.energy = 0; }
    buildOnb(); onbIdx = 0;
    requestAnimationFrame(() => { const m = el('onbModal'); if (m) m.classList.add('open'); onbGo(0); });
    logSignal('onboard', force ? 'replay' : 'start');
  }
  function closeOnb(done) {
    const m = el('onbModal'); if (m) { m.classList.remove('open'); setTimeout(() => { if (m && !m.classList.contains('open')) m.remove(); }, 400); }
    if (done) { try { localStorage.setItem(ONB_KEY, '1'); } catch (e) {} }
  }
  function maybeOnboard() { try { openOnb(false); } catch (e) {} }

  /* ------------------------- daily check-in "moment" ------------------------ */
  // A dismissible front-door prompt, distinct from the onboarding tutorial above (own
  // classes/ids: .ci / #ciModal, never .onb / #onbModal). Shows once a day, first open only,
  // and ONLY once onboarding is truly behind them (ONB_KEY already true when boot() started —
  // see maybeOpenCheckin) and today has nothing logged yet. Every answer writes through the
  // exact same setLog() the persistent Today card uses, and renderToday() is called after
  // every tap so the card behind the modal is already live when this closes — no separate
  // sync step, no parallel state. Do NOT let this touch renderToday()/todaySteps()/row
  // visibility — that card's "always visible, any order" behavior is settled (see comment
  // above renderToday, v86->v88 history).
  const CI_KEY = (d) => 'hlc:checkinprompt:' + d;
  const ciBoltSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" stroke-linejoin="round"/></svg>';
  const ciCupSvg = '<svg viewBox="0 0 24 24"><path d="M6 3h12l-1.4 15.2A2 2 0 0114.6 20H9.4a2 2 0 01-2-1.8L6 3z" stroke-linejoin="round"/><path d="M6.6 9h10.8" stroke-linecap="round"/></svg>';
  function greetingPeriod() { const h = new Date().getHours(); return h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'; }
  function greetingText() {
    const p = greetingPeriod();
    const fb = p === 'morning' ? 'Good morning.' : p === 'afternoon' ? 'Good afternoon.' : 'Good evening.';
    return wt('ci_greeting_' + p, fb);
  }
  function ciMealsForToday() {
    const day = (state.week && state.week.days) ? state.week.days[weekTodayIdx()] : null;
    return day ? WEEK_SLOTS.filter((s) => day[s]) : [];
  }
  // Set as a side effect of ciSlideGreeting() (always the FIRST slide built — see ciSteps()),
  // read afterwards by ciSlideDone() to decide whether this session earns the identity-
  // reinforcement line — 'drift' | 'streak' | null. Kept here rather than a 3rd call site for
  // streakAtRisk()/lapse() in buildCi(), so the ADR's "exactly N consumers" invariant sweep
  // stays honest (streakAtRisk(): bumpStreak + here; lapse(): here only).
  let ciRecoveryKind = null;
  function ciSlideGreeting() {
    const s = store.streak;
    // lapse() is a DIFFERENT signal from streakAtRisk() — it reads the PLAN (how much of the
    // last 2 weeks got logged), not the streak NUMBER — and the two can both be true at once.
    // One clear message, never two competing ones: the plan-recovery framing wins because it's
    // the more actionable ask (decision_hlc_brain_behavioral_system.md §2 #6/#13).
    const drift = lapse();
    if (drift) {
      ciRecoveryKind = 'drift';
      return `<div class="ciSlide"><div class="ciArt ciUp" style="--d:40ms">${ONB_SPARK}</div>
        <div class="ciEb ciUp" style="--d:180ms">${esc(wt('ci_lapse_eyebrow', 'No pressure'))}</div>
        <h2 class="ciH serif ciUp" style="--d:250ms">${esc(wt('ci_lapse_h', "Let's simplify today."))}</h2>
        <p class="ciP ciUp" style="--d:330ms">${esc(wt('ci_lapse_sub', "This week got heavy — just get one meal right today, and that's a win."))}</p>
        <button class="btn fill ciCta ciUp" style="--d:530ms" data-cijump="meals">${esc(wt('ci_lapse_cta', 'Just one meal'))}</button></div>`;
    }
    // Julia liked YouVersion Bible's streak recovery: a broken streak becomes an active,
    // warm moment to reclaim — never a silent loss, never a guilt trip. This replaces the
    // normal greeting outright (not an extra step) so recovering is the SAME one-tap "Let's
    // go" as any other day, just honestly framed. See streakAtRisk()/bumpStreak().
    const risk = streakAtRisk();
    ciRecoveryKind = risk ? 'streak' : null;
    if (risk) {
      // Named honestly, not glossed over ("Julia: apoio e incentivo, sem passar pano") — the
      // gap is gapDays-1 (days strictly BETWEEN the last log and today, not today itself).
      const missed = Math.max(1, risk.gapDays - 1);
      return `<div class="ciSlide"><div class="ciArt ciUp" style="--d:40ms">${flameSvg}</div>
        <div class="ciEb ciUp" style="--d:180ms">${esc(wt('ci_recover_eyebrow', 'Welcome back'))}</div>
        <h2 class="ciH serif ciUp" style="--d:250ms">${esc(wt('ci_recover_h', 'Pick up your {n}-day streak?').replace('{n}', risk.count))}</h2>
        <p class="ciP ciUp" style="--d:330ms">${esc(wt('ci_recover_sub', 'You missed {g} days — no judgment. Log today and your streak continues.').replace('{g}', missed))}</p>
        <button class="btn fill ciCta ciUp" style="--d:530ms" data-cinext>${esc(wt('ci_recover_cta', 'Continue my streak'))}</button></div>`;
    }
    const streak = s.count ? `<span class="ciStreak ciUp" style="--d:460ms">${flameSvg}<span>${esc(wt('ci_greeting_streak', 'Day {n} — let’s keep it going').replace('{n}', s.count))}</span></span>` : '';
    return `<div class="ciSlide"><div class="ciArt ciUp" style="--d:40ms">${ONB_SPARK}</div>
      <div class="ciEb ciUp" style="--d:180ms">${esc(wt('ci_eyebrow', 'Your daily check-in'))}</div>
      <h2 class="ciH serif ciUp" style="--d:250ms">${esc(greetingText())}</h2>
      <p class="ciP ciUp" style="--d:330ms">${esc(wt('ci_greeting_sub', 'A quick check-in before you dive in?'))}</p>
      ${streak}
      <button class="btn fill ciCta ciUp" style="--d:530ms" data-cinext>${esc(wt('ci_greeting_cta', "Let's go"))}</button></div>`;
  }
  function ciSlideEnergy() {
    const log = state.log[todayKey()] || {};
    const opts = [['low', 'energy_low'], ['ok', 'energy_ok'], ['great', 'energy_great']];
    const rows = opts.map(([v, k], i) => `<button class="ciEnergy ${v}${log.energy === v ? ' on' : ''} ciUp" style="--d:${140 + i * 80}ms" data-cienergy="${v}"><span class="ciEIco">${ciBoltSvg}</span><span>${esc(wt(k, v))}</span></button>`).join('');
    return `<div class="ciSlide"><div class="ciEb ciUp" style="--d:30ms">${esc(wt('ci_eyebrow_energy', 'One quick read'))}</div>
      <h2 class="ciH serif ciUp" style="--d:90ms">${esc(wt('ci_energy_h', "How's your energy right now?"))}</h2>
      <div class="ciEnergies">${rows}</div></div>`;
  }
  function ciSlideWater() {
    const water = (state.log[todayKey()] || {}).water || 0;
    return `<div class="ciSlide"><div class="ciEb ciUp" style="--d:30ms">${esc(wt('ci_eyebrow_water', 'Stay ahead of it'))}</div>
      <h2 class="ciH serif ciUp" style="--d:90ms">${esc(wt('ci_water_h', 'Had any water yet?'))}</h2>
      <button class="ciCup ciUp" style="--d:190ms" data-ciwater aria-label="${esc(wt('ci_water_cta', 'Tap the cup to add one'))}">${ciCupSvg}</button>
      <p class="ciCupCount ciUp" style="--d:280ms">${esc(wt('ci_water_cta', 'Tap the cup to add one'))} · <b id="ciCupN">${water}</b> ${esc(wt('today_cups', 'cups'))}</p></div>`;
  }
  function ciSlideMeals() {
    const meals = ciMealsForToday();
    const log = state.log[todayKey()] || {};
    const rows = meals.map((s, i) => { const on = log.meals && log.meals[s]; return `<button class="ciMeal${on ? ' on' : ''} ciUp" style="--d:${110 + i * 70}ms" data-cimeal="${s}"><span class="ciMealTick">${checkSvg}</span><span>${esc(wt('dp_' + s, s))}</span></button>`; }).join('');
    return `<div class="ciSlide"><div class="ciEb ciUp" style="--d:20ms">${esc(wt('ci_eyebrow_meals', 'Since you opened the app'))}</div>
      <h2 class="ciH serif ciUp" style="--d:80ms">${esc(wt('ci_meals_h', 'What have you had so far?'))}</h2>
      <div class="ciMeals">${rows}</div>
      <button class="btn fill ciCta ciUp" style="--d:${180 + meals.length * 70}ms" data-cinext>${esc(wt('ci_meals_done', 'Continue'))}</button></div>`;
  }
  function ciSlideDone() {
    // Identity-reinforcement (ADR §2 #14 / this build's item 5): a recovery isn't just the
    // counter silently continuing — name what they just did, framed as who they're becoming,
    // not a raw number.
    const identity = ciRecoveryKind ? `<p class="ciIdentity ciUp" style="--d:280ms">${esc(wt('ci_done_identity', "You're getting better at picking this back up."))}</p>` : '';
    return `<div class="ciSlide"><div class="ciRevBadge ciUp" style="--d:0ms">${checkSvg}</div>
      <h2 class="ciH serif ciUp" style="--d:100ms">${esc(wt('ci_done_h', "You're set for today"))}</h2>
      <p class="ciP ciUp" style="--d:190ms">${esc(wt('ci_done_p', "Find the rest whenever you're ready — it's all right here."))}</p>${identity}</div>`;
  }
  const CI_SLIDE_FN = { greeting: ciSlideGreeting, energy: ciSlideEnergy, water: ciSlideWater, meals: ciSlideMeals, done: ciSlideDone };
  function ciSteps() {
    const steps = ['greeting', 'energy', 'water'];
    if (ciMealsForToday().length) steps.push('meals');
    steps.push('done');
    return steps;
  }
  let ciIdx = 0, ciStepsCache = [];
  function buildCi() {
    if (el('ciModal')) return;
    ciStepsCache = ciSteps();
    // 'greeting' is always steps[0] (ciSteps()) and sets ciRecoveryKind as a side effect —
    // by the time this .map() reaches 'done' (always last), the verdict is already set.
    const slides = ciStepsCache.map((s) => CI_SLIDE_FN[s]()).join('');
    const m = document.createElement('div');
    m.className = 'ci'; m.id = 'ciModal'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', tr('ci_eyebrow'));
    m.innerHTML = `<div class="ciCard"><button class="ciSkip" id="ciSkip">${esc(wt('ci_skip', "I'll fill it in manually"))}</button>` +
      `<div class="ciViewport"><div class="ciTrack" id="ciTrack">${slides}</div></div></div>`;
    document.body.appendChild(m);
    el('ciSkip').onclick = () => closeCi(false);
  }
  function ciGo(i) {
    const total = ciStepsCache.length;
    ciIdx = Math.max(0, Math.min(total - 1, i));
    const track = el('ciTrack'); if (track) track.style.transform = `translateX(${-ciIdx * 100}%)`;
    document.querySelectorAll('#ciTrack .ciSlide').forEach((s, idx) => s.classList.toggle('ciShown', idx === ciIdx));
    if (ciStepsCache[ciIdx] === 'done') {
      haptic([12, 45, 18]);
      const badge = document.querySelector('#ciTrack .ciSlide.ciShown .ciRevBadge'); if (badge) burst(badge);
      setTimeout(() => closeCi(true), 1300);
    }
  }
  function ciAdvance(delay) { setTimeout(() => ciGo(ciIdx + 1), delay || 500); }
  function openCiPrompt() {
    if (el('onbModal') && el('onbModal').classList.contains('open')) return; // never stack on the onboarding tutorial
    if (dayLogged(todayKey())) return; // nothing to front-door — the persistent card already has it
    try { if (localStorage.getItem(CI_KEY(todayKey()))) return; } catch (e) {}
    buildCi(); ciIdx = 0;
    requestAnimationFrame(() => { const m = el('ciModal'); if (m) m.classList.add('open'); ciGo(0); });
    logSignal('checkin', 'start');
  }
  function closeCi(done) {
    const m = el('ciModal'); if (m) { m.classList.remove('open'); setTimeout(() => { if (m && !m.classList.contains('open')) m.remove(); }, 400); }
    try { localStorage.setItem(CI_KEY(todayKey()), '1'); } catch (e) {}
    logSignal('checkin', done ? 'done' : 'skip');
  }
  // Only for RETURNING visitors who already finished onboarding before this session started
  // (ONB_KEY is set inside closeOnb(done), never before) — a brand-new visitor mid-onboarding
  // this same boot() never reaches this true, so the two prompts can't collide.
  function maybeOpenCheckin() { try { if (localStorage.getItem(ONB_KEY)) openCiPrompt(); } catch (e) {} }

  /* ---------------------------------- boot --------------------------------- */
  async function boot() {
    // bumpStreak() no longer runs here — it fires from setLog() now, so opening the app
    // never advances a streak on its own (see the comment above setLog()).
    // Hydrate the onboarding assessment for guests (server value wins once signed in).
    try { if (!state.assessment) { const a = JSON.parse(localStorage.getItem('hlc:assess') || 'null'); if (a && Array.isArray(a.goals)) state.assessment = a; } } catch (e) {}
    render();
    triggerReveal();
    checkStreakMilestone();
    checkWeekMomentum();
    if (curLang() !== 'en') loadRecipeI18n().then(() => render());
    if (store.token) {
      try { applyAccount(await api('/api/me')); render(); }
      catch (e) { if (e.status === 401) { store.token = ''; state.user = null; render(); } }
    }
    await handleCheckoutReturn();
    // Oura connect return + pull the latest sleep/readiness into the Coach
    try {
      const qs = new URLSearchParams(location.search);
      const rq = qs.get('r');
      if (rq && RECIPES.some((x) => x.id === rq)) { history.replaceState({}, '', location.pathname); const openIt = () => openRecipe(rq); if (curLang() !== 'en' && !window.HLC_I18N) loadRecipeI18n().then(openIt); else openIt(); }
      const oq = qs.get('oura');
      if (oq) { history.replaceState({}, '', location.pathname); if (oq === 'connected') toast(wt('oura_ok', 'Oura Ring connected.')); }
      if (loggedIn()) api('/api/oura/data').then((d) => { if (d && d.connected) { state.oura = d; renderCoach(); } }).catch(() => {});
    } catch (e) {}
    logSignal('view'); // pageview
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    maybeOnboard();
    maybeOpenCheckin();
  }
  boot();

  // First-party, ANONYMOUS aggregate signal. `detail` is ONLY ever a category / recipe id /
  // search term / topic keyword — never a person (the events table has no user_id).
  // Fire-and-forget; hoisted so any handler above can call it.
  function logSignal(kind, detail) {
    const body = detail ? { kind, detail: String(detail).slice(0, 64) } : { kind };
    fetch(API + '/api/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  }
})();
