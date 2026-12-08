"""Public vocabularies for profile-derived funder searches."""

# These are public search terms, not workspace facts. The planner selects from them;
# the public connector never accepts the model's free-text rationale or profile.
TOPICS = (
    "accessibility",
    "agriculture",
    "aging",
    "arts",
    "biodiversity",
    "biotechnology",
    "business development",
    "child care",
    "child welfare",
    "civil rights",
    "clean energy",
    "climate resilience",
    "community development",
    "conservation",
    "construction",
    "consumer protection",
    "crime prevention",
    "culture",
    "cybersecurity",
    "data science",
    "democracy",
    "disability",
    "disaster relief",
    "economic development",
    "education",
    "employment",
    "energy",
    "engineering",
    "environment",
    "equity",
    "food security",
    "forestry",
    "health",
    "health care",
    "historic preservation",
    "homelessness",
    "housing",
    "human services",
    "humanities",
    "indigenous communities",
    "infrastructure",
    "international development",
    "jobs",
    "justice",
    "libraries",
    "literacy",
    "manufacturing",
    "medical research",
    "mental health",
    "museums",
    "natural resources",
    "nutrition",
    "ocean science",
    "public health",
    "public safety",
    "recreation",
    "research",
    "rural development",
    "science",
    "small business",
    "social services",
    "solar energy",
    "space",
    "sports",
    "STEM",
    "technology",
    "training",
    "transportation",
    "veterans",
    "water",
    "wildlife",
    "workforce development",
    "youth",
    "youth literacy",
)
PUBLIC_TERMS = {s.casefold(): s for s in TOPICS}
REGION_NAMES = (
    "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|District of Columbia|"
    "Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|"
    "Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|"
    "New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|"
    "Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|"
    "West Virginia|Wisconsin|Wyoming|Puerto Rico|American Samoa|Guam|Northern Mariana Islands|"
    "US Virgin Islands|Africa|Sub-Saharan Africa|Asia|Europe|Latin America|Middle East|North America|"
    "South America|Oceania|United States"
)
REGIONS = {name.casefold(): name for name in REGION_NAMES.split("|")}

# ISO 3166-1 public country codes.
COUNTRY_CODES = (
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ "
    "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO "
    "FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE "
    "JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO "
    "MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW "
    "PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM "
    "TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
)
COUNTRIES = frozenset(COUNTRY_CODES.split())


def allowed_region(value):
    if not value:
        return None
    key = value.strip()
    return REGIONS.get(key.casefold()) or (
        key.upper() if key.upper() in COUNTRIES else None
    )
