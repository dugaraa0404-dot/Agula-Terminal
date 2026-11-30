/* ============================================================================
   Agula Terminal — HISTDATA: curated geopolitical and market-shock events.
   `date` is the first trading day on which markets could react (not always the day the event began).
   Descriptions are brief summaries written for orientation; the market reaction shown in HIST is measured
   from price data, not taken from these texts.
   ========================================================================== */
'use strict';

const HISTDATA = (() => {
  const events = [
 {
  "id": "oilembargo1973",
  "date": "1973-10-17",
  "title": "OAPEC oil embargo",
  "cat": "Energy",
  "region": "Middle East",
  "sev": 5,
  "what": "After the Yom Kippur War began on 6 October, Arab oil producers announced production cuts and an embargo on countries that backed Israel.",
  "why": "Oil prices roughly quadrupled within months. The shock fed inflation, pushed central banks to tighten and led into the 1973–74 bear market and recession."
 },
 {
  "id": "iran1979",
  "date": "1979-01-16",
  "title": "Iranian revolution",
  "cat": "Energy",
  "region": "Middle East",
  "sev": 4,
  "what": "The Shah left Iran and the monarchy fell; Iranian oil exports were disrupted for months and then cut again after the Iran–Iraq war began in 1980.",
  "why": "A loss of a large exporter in a tight market doubled oil prices over 1979–80 and added to the inflation that the Federal Reserve fought with very high interest rates."
 },
 {
  "id": "iraniraq1980",
  "date": "1980-09-22",
  "title": "Iran–Iraq war begins",
  "cat": "War",
  "region": "Middle East",
  "sev": 3,
  "what": "Iraq invaded Iran, putting two large producers' output and Gulf shipping at risk for eight years.",
  "why": "Oil rose on supply fear, though other producers and demand weakness limited the lasting effect."
 },
 {
  "id": "blackmonday1987",
  "date": "1987-10-19",
  "title": "Black Monday",
  "cat": "Financial crisis",
  "region": "United States",
  "sev": 4,
  "what": "Global equity markets crashed in a single day; the Dow fell more than 20%. Portfolio insurance selling, high valuations and tension over Gulf shipping and the dollar were cited.",
  "why": "A market-structure shock, not a geopolitical one, but it shows how fast fear can spread when many investors sell the same way. The Federal Reserve eased and markets recovered within about two years."
 },
 {
  "id": "gulf1990",
  "date": "1990-08-02",
  "title": "Iraq invades Kuwait",
  "cat": "War",
  "region": "Middle East",
  "sev": 5,
  "what": "Iraq occupied Kuwait; the UN imposed sanctions and a US-led coalition built up forces. Roughly 4 million barrels a day of supply were removed.",
  "why": "Oil more than doubled in two months, equities fell and a recession followed. Prices collapsed when the air campaign began in January 1991, which is the classic case of 'sell the rumour, buy the war'."
 },
 {
  "id": "desertstorm1991",
  "date": "1991-01-17",
  "title": "Operation Desert Storm begins",
  "cat": "War",
  "region": "Middle East",
  "sev": 3,
  "what": "The coalition air campaign against Iraq started, removing the uncertainty that had kept oil high.",
  "why": "Oil fell about a third in a day and equities rallied: the feared supply loss did not happen."
 },
 {
  "id": "asia1997",
  "date": "1997-07-02",
  "title": "Asian financial crisis",
  "cat": "Financial crisis",
  "region": "Asia-Pacific",
  "sev": 4,
  "what": "Thailand floated the baht; currencies and stock markets in Indonesia, South Korea, Malaysia and others collapsed over the following year.",
  "why": "Capital flight, currency pegs breaking and foreign-currency debt. A model case of contagion across emerging markets and of a stronger dollar hurting them."
 },
 {
  "id": "russia1998",
  "date": "1998-08-17",
  "title": "Russia defaults, LTCM crisis",
  "cat": "Financial crisis",
  "region": "Europe",
  "sev": 4,
  "what": "Russia devalued the rouble and defaulted on domestic debt; the hedge fund LTCM then needed a Federal Reserve-organised rescue.",
  "why": "Flight to quality: Treasury yields fell, credit spreads widened and volatility spiked in the weeks after."
 },
 {
  "id": "sept112001",
  "date": "2001-09-11",
  "title": "September 11 attacks",
  "cat": "War",
  "region": "United States",
  "sev": 5,
  "what": "Terror attacks in New York and Washington closed US markets for four trading days.",
  "why": "On reopening on 17 September the S&P 500 fell about 5% and the VIX jumped; stocks regained the losses within about a month after the Fed cut rates and the initial fear faded."
 },
 {
  "id": "iraq2003",
  "date": "2003-03-20",
  "title": "US-led invasion of Iraq",
  "cat": "War",
  "region": "Middle East",
  "sev": 3,
  "what": "Coalition forces invaded Iraq after months of build-up.",
  "why": "Markets had priced the uncertainty beforehand and rallied when fighting began, while oil dropped from its war premium."
 },
 {
  "id": "lehman2008",
  "date": "2008-09-15",
  "title": "Lehman Brothers collapse",
  "cat": "Financial crisis",
  "region": "United States",
  "sev": 5,
  "what": "Lehman filed for bankruptcy, freezing interbank lending worldwide.",
  "why": "Not geopolitical, but the reference case for systemic panic: the VIX passed 80, equities fell by more than a third in the following months and government bond yields fell sharply."
 },
 {
  "id": "greece2010",
  "date": "2010-05-03",
  "title": "Greek bailout, euro-area debt crisis",
  "cat": "Financial crisis",
  "region": "Europe",
  "sev": 3,
  "what": "The euro area and IMF agreed a €110 billion rescue of Greece as doubts about government debt spread to Portugal, Ireland, Spain and Italy.",
  "why": "Peripheral bond yields rose, the euro weakened and safe-haven demand lifted the dollar and German bunds."
 },
 {
  "id": "fukushima2011",
  "date": "2011-03-14",
  "title": "Tōhoku earthquake and Fukushima",
  "cat": "Disaster",
  "region": "Asia-Pacific",
  "sev": 3,
  "what": "A magnitude 9.0 earthquake and tsunami hit Japan on 11 March and damaged the Fukushima nuclear plant.",
  "why": "Japanese equities fell sharply and the yen surged until the G7 intervened; uranium and Japanese supply chains were hit."
 },
 {
  "id": "libya2011",
  "date": "2011-02-22",
  "title": "Libyan uprising",
  "cat": "Energy",
  "region": "Africa",
  "sev": 2,
  "what": "Fighting cut Libya's oil exports of about 1.6 million barrels a day as the Arab Spring spread.",
  "why": "Brent rose by about 15% in days, with the sweet-crude shortage hitting European refiners hardest."
 },
 {
  "id": "usdowngrade2011",
  "date": "2011-08-08",
  "title": "US credit rating downgraded",
  "cat": "Financial crisis",
  "region": "United States",
  "sev": 3,
  "what": "Standard & Poor's cut the US from AAA to AA+ after the debt-ceiling dispute.",
  "why": "Equities fell 6.7% on the first trading day, yet Treasuries rallied: investors still ran to US government bonds."
 },
 {
  "id": "crimea2014",
  "date": "2014-03-03",
  "title": "Russia takes over Crimea",
  "cat": "War",
  "region": "Europe",
  "sev": 3,
  "what": "Russian forces took control of Crimea in late February and annexed it in March; the US and EU imposed their first sanctions.",
  "why": "A short risk-off move in Russian assets and a modest rise in gas and wheat prices; global equities recovered quickly because trade with Russia was largely untouched."
 },
 {
  "id": "opec2014",
  "date": "2014-11-28",
  "title": "OPEC declines to cut output",
  "cat": "Energy",
  "region": "Middle East",
  "sev": 3,
  "what": "OPEC decided not to cut production despite rising US shale supply.",
  "why": "Crude fell from over $100 to under $30 in 15 months, hurting energy equities, Russia, Venezuela and Gulf budgets while helping importers."
 },
 {
  "id": "yuan2015",
  "date": "2015-08-11",
  "title": "China devalues the yuan",
  "cat": "Financial crisis",
  "region": "Asia-Pacific",
  "sev": 3,
  "what": "The People's Bank of China changed how it set the yuan fixing, causing a 2% fall. Global equities sold off on 24 August.",
  "why": "Fear of a Chinese slowdown hit commodities, emerging markets and global equities; the VIX briefly passed 40."
 },
 {
  "id": "brexit2016",
  "date": "2016-06-24",
  "title": "Brexit referendum",
  "cat": "Politics",
  "region": "Europe",
  "sev": 3,
  "what": "The UK voted to leave the European Union.",
  "why": "Sterling fell about 8% in a day, the worst on record, and global equities dropped more than 3% before recovering within two weeks."
 },
 {
  "id": "trump2016",
  "date": "2016-11-09",
  "title": "US presidential election",
  "cat": "Politics",
  "region": "United States",
  "sev": 2,
  "what": "Donald Trump won the US presidency unexpectedly.",
  "why": "Futures fell overnight, then equities reversed on expectations of tax cuts and spending; bond yields and the dollar rose sharply."
 },
 {
  "id": "trade2018",
  "date": "2018-03-22",
  "title": "US announces China tariffs",
  "cat": "Trade",
  "region": "United States",
  "sev": 3,
  "what": "The US announced tariffs on about $50 billion of Chinese goods, beginning a trade conflict that grew over two years.",
  "why": "Equities fell about 2.5% in a day, with industrials, semiconductors and soybeans most exposed."
 },
 {
  "id": "irandeal2018",
  "date": "2018-05-08",
  "title": "US leaves Iran nuclear deal",
  "cat": "Sanctions",
  "region": "Middle East",
  "sev": 2,
  "what": "The US withdrew from the 2015 agreement and said it would restore sanctions on Iranian oil.",
  "why": "Oil rose on expected loss of Iranian exports, though other producers largely made up the supply."
 },
 {
  "id": "trump2019",
  "date": "2019-05-06",
  "title": "US–China talks falter, tariffs raised",
  "cat": "Trade",
  "region": "United States",
  "sev": 3,
  "what": "On 5 May the US president threatened to lift tariffs on $200 billion of Chinese goods to 25%; talks broke down and the increase took effect on 10 May.",
  "why": "Equities fell about 2.4% on 13 May after China retaliated; the yuan weakened and Treasury yields fell."
 },
 {
  "id": "abqaiq2019",
  "date": "2019-09-16",
  "title": "Attack on Saudi Abqaiq oil plant",
  "cat": "Energy",
  "region": "Middle East",
  "sev": 4,
  "what": "Drones and missiles hit Saudi Aramco facilities, briefly knocking out about 5% of world oil supply.",
  "why": "Brent jumped about 15% on the first day, the largest one-day rise on record, then gave it all back within two weeks as Saudi output was restored."
 },
 {
  "id": "soleimani2020",
  "date": "2020-01-03",
  "title": "US kills Iranian general Soleimani",
  "cat": "War",
  "region": "Middle East",
  "sev": 3,
  "what": "A US drone strike in Baghdad killed Qasem Soleimani; Iran fired missiles at US bases on 8 January.",
  "why": "Oil and gold rose and equities dipped for two days; the move reversed once it was clear that neither side wanted a wider war."
 },
 {
  "id": "covid2020",
  "date": "2020-02-24",
  "title": "COVID-19 spreads globally",
  "cat": "Pandemic",
  "region": "Global",
  "sev": 5,
  "what": "Outbreaks in Italy and South Korea in late February led to lockdowns around the world.",
  "why": "Equities fell by about a third in five weeks, the fastest bear market on record, and oil collapsed; central banks and governments then eased on an unprecedented scale and markets recovered."
 },
 {
  "id": "oilwar2020",
  "date": "2020-03-09",
  "title": "Saudi–Russia oil price war",
  "cat": "Energy",
  "region": "Middle East",
  "sev": 4,
  "what": "After OPEC+ talks failed, Saudi Arabia cut prices and raised output while demand was collapsing.",
  "why": "Brent fell about a quarter in one day, the largest drop since 1991, and the S&P 500 fell 7.6% with energy credit under stress."
 },
 {
  "id": "suez2021",
  "date": "2021-03-23",
  "title": "Suez Canal blocked by Ever Given",
  "cat": "Shipping",
  "region": "Middle East",
  "sev": 2,
  "what": "A container ship ran aground and blocked the canal for six days, holding up about 12% of world trade.",
  "why": "Freight rates and tanker rates rose and Brent gained around 6%, but the effect faded when the ship was refloated."
 },
 {
  "id": "kabul2021",
  "date": "2021-08-16",
  "title": "Taliban take Kabul",
  "cat": "War",
  "region": "Asia-Pacific",
  "sev": 2,
  "what": "The Afghan government collapsed as US forces withdrew.",
  "why": "A small risk-off move: Treasuries and gold rose slightly while US equities were little changed."
 },
 {
  "id": "ukraine2022",
  "date": "2022-02-24",
  "title": "Russia invades Ukraine",
  "cat": "War",
  "region": "Europe",
  "sev": 5,
  "what": "Russia launched a full-scale invasion of Ukraine; the West imposed sweeping sanctions and froze Russian central bank reserves.",
  "why": "Brent topped $120 in March, European gas and wheat prices roughly doubled, inflation rose and central banks tightened faster. Equities fell but were also driven by rate fears."
 },
 {
  "id": "russiaoilban2022",
  "date": "2022-03-08",
  "title": "US bans Russian oil imports",
  "cat": "Sanctions",
  "region": "Europe",
  "sev": 3,
  "what": "The US prohibited imports of Russian oil, gas and coal; the UK and EU announced phase-outs.",
  "why": "Brent briefly reached about $128 and then fell back sharply as stock releases, demand loss and rerouted flows eased the shortage."
 },
 {
  "id": "pelosi2022",
  "date": "2022-08-02",
  "title": "Pelosi visits Taiwan, China holds drills",
  "cat": "Technology",
  "region": "Asia-Pacific",
  "sev": 3,
  "what": "The US House Speaker visited Taipei; China fired missiles over the island and began large-scale exercises.",
  "why": "A brief dip in Asian equities and the Taiwan dollar, little lasting effect: a test of how markets treat Taiwan risk."
 },
 {
  "id": "gilts2022",
  "date": "2022-09-23",
  "title": "UK mini-budget gilt crisis",
  "cat": "Financial crisis",
  "region": "Europe",
  "sev": 3,
  "what": "Unfunded tax cuts sent gilt yields soaring and forced leveraged pension funds to sell, leading the Bank of England to intervene.",
  "why": "Sterling hit a record low against the dollar and liability-driven investment funds were forced sellers, a reminder that leverage turns rate moves into crises."
 },
 {
  "id": "nordstream2022",
  "date": "2022-09-26",
  "title": "Nord Stream pipelines damaged",
  "cat": "Energy",
  "region": "Europe",
  "sev": 3,
  "what": "Explosions ruptured the Nord Stream 1 and 2 gas pipelines in the Baltic Sea. The cause was widely investigated.",
  "why": "Gas had already been cut off, so the market effect was limited, but it removed any chance of Russian pipeline flows to Germany returning that winter."
 },
 {
  "id": "svb2023",
  "date": "2023-03-10",
  "title": "Silicon Valley Bank collapse",
  "cat": "Financial crisis",
  "region": "United States",
  "sev": 3,
  "what": "SVB failed after a deposit run; Signature Bank and later First Republic followed, and Credit Suisse was taken over by UBS.",
  "why": "Regional bank stocks fell by around 30–60%, two-year Treasury yields fell the most since 1987 and gold rose."
 },
 {
  "id": "hamas2023",
  "date": "2023-10-09",
  "title": "Hamas attack on Israel",
  "cat": "War",
  "region": "Middle East",
  "sev": 4,
  "what": "Hamas attacked southern Israel on 7 October, beginning the Gaza war.",
  "why": "Oil rose about 4% and gold, defence stocks and the dollar rose on the first trading day; the effect faded because no oil supply was lost."
 },
 {
  "id": "redsea2023",
  "date": "2023-12-15",
  "title": "Red Sea shipping attacks",
  "cat": "Shipping",
  "region": "Middle East",
  "sev": 3,
  "what": "After Houthi attacks on merchant ships, Maersk, Hapag-Lloyd and others suspended Suez transits and rerouted around Africa.",
  "why": "Container freight rates more than doubled and shipping stocks rose; oil moved little because the supply of crude was unaffected."
 },
 {
  "id": "iran2024",
  "date": "2024-04-15",
  "title": "Iran fires drones and missiles at Israel",
  "cat": "War",
  "region": "Middle East",
  "sev": 3,
  "what": "Iran launched its first direct attack on Israel after a strike on its Damascus consulate on 1 April; almost all projectiles were intercepted.",
  "why": "Oil and gold edged up before the attack and fell back afterwards: a typical pattern of risk premium that fades once the outcome is clear."
 },
 {
  "id": "yencarry2024",
  "date": "2024-08-05",
  "title": "Yen carry-trade unwind",
  "cat": "Financial crisis",
  "region": "Asia-Pacific",
  "sev": 3,
  "what": "After the Bank of Japan raised rates and US data weakened, the yen surged and Japanese stocks fell about 12% in a day.",
  "why": "The VIX briefly spiked above 60 in early trading before normalising within days; a leverage unwind, not a geopolitical shock."
 },
 {
  "id": "iranmissile2024",
  "date": "2024-10-02",
  "title": "Iran missile barrage on Israel",
  "cat": "War",
  "region": "Middle East",
  "sev": 3,
  "what": "Iran fired about 180 ballistic missiles at Israel on 1 October, and markets feared Israeli retaliation on Iran's oil facilities.",
  "why": "Brent gained around 5% in a day, then fell as it became clear Israel's response would avoid oil infrastructure."
 },
 {
  "id": "deepseek2025",
  "date": "2025-01-27",
  "title": "DeepSeek AI model shock",
  "cat": "Technology",
  "region": "Asia-Pacific",
  "sev": 3,
  "what": "A Chinese lab released a competitive AI model reportedly built at a fraction of the cost of US models, raising doubts about US AI chip demand.",
  "why": "Nvidia fell about 17% in a day and the Nasdaq about 3%, showing how exposed markets are to technology leadership and export-control assumptions."
 },
 {
  "id": "tariffs2025",
  "date": "2025-04-03",
  "title": "US 'reciprocal' tariffs announced",
  "cat": "Trade",
  "region": "United States",
  "sev": 4,
  "what": "On 2 April the US announced broad tariffs on imports from almost all countries, with China's effective rate rising above 100% within days.",
  "why": "The S&P 500 fell about 10% in two days, the VIX passed 50 and the dollar weakened while Treasuries sold off, an unusual combination that signalled concern about US policy itself."
 },
 {
  "id": "tariffpause2025",
  "date": "2025-04-09",
  "title": "US pauses most tariffs for 90 days",
  "cat": "Trade",
  "region": "United States",
  "sev": 3,
  "what": "The US suspended higher tariffs on most countries except China.",
  "why": "The S&P 500 rose about 9.5% in one day, one of its biggest daily gains ever, showing how policy-driven the April sell-off had been."
 },
 {
  "id": "israeliran2025",
  "date": "2025-06-13",
  "title": "Israel strikes Iran, 12-day war",
  "cat": "War",
  "region": "Middle East",
  "sev": 4,
  "what": "Israel attacked Iranian nuclear and military sites on 13 June; the US struck Iranian nuclear facilities on 22 June and a ceasefire took effect on 24 June.",
  "why": "Brent jumped by about 7–10% on the first day and then fell back to its starting level once Iran's response proved limited and the Strait of Hormuz stayed open."
 },
 {
  "id": "rareearth2025",
  "date": "2025-10-10",
  "title": "China expands rare-earth export controls",
  "cat": "Technology",
  "region": "Asia-Pacific",
  "sev": 3,
  "what": "China extended export licensing on rare-earth elements and related technologies, and the US threatened new tariffs in response.",
  "why": "US equities fell about 2.7% on 10 October as investors priced risk to chips, defence and electric vehicles that depend on magnets; the dispute eased within weeks."
 }
];
  events.forEach(e => { e.t = Date.parse(e.date + 'T12:00:00Z'); e.year = +e.date.slice(0, 4); });
  events.sort((a, b) => a.t - b.t);
  const CATS = { Energy: '#f3b14a', War: '#ff6378', Sanctions: '#b48cff', Trade: '#ff9a62', 'Financial crisis': '#5ec4f2', Pandemic: '#7ee08a', Politics: '#9fb3c8', Technology: '#f280c2', Shipping: '#e4e36b', Disaster: '#8592a3' };
  return { events, byId: Object.fromEntries(events.map(e => [e.id, e])), CATS };
})();
