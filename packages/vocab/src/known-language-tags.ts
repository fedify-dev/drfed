// DrFed: A web-based platform for developing and debugging ActivityPub apps
// Copyright (C) 2026 DrFed team
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

/**
 * The language tags that `LocalizedText` names as properties, each described
 * in {@link KnownLocalizedText}.  BCP 47 defines language tags and the IANA
 * Language Subtag Registry that lists their subtags, and Unicode CLDR lists
 * the locales it has data for:
 *
 *  -  BCP 47: <https://www.rfc-editor.org/info/bcp47>
 *  -  IANA Language Subtag Registry:
 *     <https://www.iana.org/assignments/language-subtag-registry/language-subtag-registry>
 *  -  CLDR available locales:
 *     <https://github.com/unicode-org/cldr-json/blob/main/cldr-json/cldr-core/availableLocales.json>
 *
 * As the registry stands in its 2026-11-18 edition and CLDR in its version
 * 49, this covers only the minimized forms of the registry's 184
 * two-letter language subtags that are not deprecated and of the 656
 * locales besides the root, `und`, that CLDR lists as available, which come
 * to these 675 tags.  A tag whose description names other tags is
 * also what they minimize to, as `zh-TW` is for `zh-Hant`.
 * `LocalizedText` still takes any other key, such as a valid tag that none
 * of these sources lists.  If a tag is missing, issues and contributions are
 * welcome at <https://github.com/fedify-dev/drfed/issues>.
 */
export const KNOWN_LANGUAGE_TAGS = [
  "aa",
  "ab",
  "ady",
  "ady-JO",
  "ady-TR",
  "ae",
  "af",
  "af-NA",
  "agq",
  "ak",
  "am",
  "an",
  "ar",
  "ar-AE",
  "ar-BH",
  "ar-DJ",
  "ar-DZ",
  "ar-EH",
  "ar-ER",
  "ar-IL",
  "ar-IQ",
  "ar-JO",
  "ar-KM",
  "ar-KW",
  "ar-LB",
  "ar-LY",
  "ar-MA",
  "ar-MR",
  "ar-OM",
  "ar-PS",
  "ar-QA",
  "ar-SA",
  "ar-SD",
  "ar-SO",
  "ar-SS",
  "ar-SY",
  "ar-TD",
  "ar-TN",
  "ar-YE",
  "as",
  "asa",
  "ast",
  "av",
  "ay",
  "az",
  "az-Cyrl",
  "ba",
  "bal-Latn",
  "bas",
  "be",
  "be-tarask",
  "bem",
  "bez",
  "bg",
  "bgc",
  "bho",
  "bi",
  "blo",
  "bm",
  "bn",
  "bn-IN",
  "bo",
  "bo-IN",
  "br",
  "brx",
  "bs",
  "bs-Cyrl",
  "bua",
  "ca",
  "ca-AD",
  "ca-FR",
  "ca-IT",
  "ca-valencia",
  "ccp",
  "ccp-IN",
  "ce",
  "ceb",
  "cgg",
  "ch",
  "chr",
  "ckb",
  "ckb-IR",
  "co",
  "cop",
  "cr",
  "cs",
  "csw",
  "cu",
  "cv",
  "cy",
  "da",
  "da-GL",
  "dav",
  "de",
  "de-AT",
  "de-BE",
  "de-CH",
  "de-IT",
  "de-LI",
  "de-LU",
  "dje",
  "doi",
  "dsb",
  "dua",
  "dv",
  "dyo",
  "dz",
  "ebu",
  "ee",
  "ee-TG",
  "el",
  "el-CY",
  "el-polyton",
  "en",
  "en-001",
  "en-150",
  "en-AE",
  "en-AG",
  "en-AI",
  "en-AS",
  "en-AT",
  "en-AU",
  "en-BB",
  "en-BE",
  "en-BI",
  "en-BM",
  "en-BS",
  "en-BW",
  "en-BZ",
  "en-CA",
  "en-CC",
  "en-CH",
  "en-CK",
  "en-CM",
  "en-CX",
  "en-CY",
  "en-CZ",
  "en-DE",
  "en-DG",
  "en-DK",
  "en-DM",
  "en-EE",
  "en-ER",
  "en-ES",
  "en-FI",
  "en-FJ",
  "en-FK",
  "en-FM",
  "en-FR",
  "en-GB",
  "en-GD",
  "en-GE",
  "en-GG",
  "en-GH",
  "en-GI",
  "en-GM",
  "en-GS",
  "en-GU",
  "en-GY",
  "en-HK",
  "en-HU",
  "en-ID",
  "en-IE",
  "en-IL",
  "en-IM",
  "en-IN",
  "en-IO",
  "en-IT",
  "en-JE",
  "en-JM",
  "en-JP",
  "en-KE",
  "en-KI",
  "en-KN",
  "en-KY",
  "en-LC",
  "en-LR",
  "en-LS",
  "en-LT",
  "en-LV",
  "en-MG",
  "en-MH",
  "en-MO",
  "en-MP",
  "en-MS",
  "en-MT",
  "en-MU",
  "en-MV",
  "en-MW",
  "en-MY",
  "en-NA",
  "en-NF",
  "en-NG",
  "en-NL",
  "en-NO",
  "en-NR",
  "en-NU",
  "en-NZ",
  "en-PG",
  "en-PH",
  "en-PK",
  "en-PL",
  "en-PN",
  "en-PR",
  "en-PT",
  "en-PW",
  "en-RO",
  "en-RW",
  "en-SB",
  "en-SC",
  "en-SD",
  "en-SE",
  "en-SG",
  "en-SH",
  "en-SI",
  "en-SK",
  "en-SL",
  "en-SS",
  "en-SX",
  "en-SZ",
  "en-TC",
  "en-TK",
  "en-TO",
  "en-TT",
  "en-TV",
  "en-TZ",
  "en-UA",
  "en-UG",
  "en-UM",
  "en-VC",
  "en-VG",
  "en-VI",
  "en-VU",
  "en-WS",
  "en-ZA",
  "en-ZM",
  "en-ZW",
  "eo",
  "es",
  "es-419",
  "es-AR",
  "es-BO",
  "es-BR",
  "es-BZ",
  "es-CL",
  "es-CO",
  "es-CR",
  "es-CU",
  "es-DO",
  "es-EA",
  "es-EC",
  "es-GQ",
  "es-GT",
  "es-HN",
  "es-IC",
  "es-MX",
  "es-NI",
  "es-PA",
  "es-PE",
  "es-PH",
  "es-PR",
  "es-PY",
  "es-SV",
  "es-US",
  "es-UY",
  "es-VE",
  "et",
  "eu",
  "ewo",
  "fa",
  "fa-AF",
  "ff",
  "ff-Adlm",
  "ff-Adlm-BF",
  "ff-Adlm-CM",
  "ff-Adlm-GH",
  "ff-Adlm-GM",
  "ff-Adlm-GW",
  "ff-Adlm-LR",
  "ff-Adlm-MR",
  "ff-Adlm-NE",
  "ff-Adlm-NG",
  "ff-Adlm-SL",
  "ff-Adlm-SN",
  "ff-BF",
  "ff-CM",
  "ff-GH",
  "ff-GM",
  "ff-GN",
  "ff-GW",
  "ff-LR",
  "ff-MR",
  "ff-NE",
  "ff-NG",
  "ff-SL",
  "fi",
  "fil",
  "fj",
  "fo",
  "fo-DK",
  "fr",
  "fr-BE",
  "fr-BF",
  "fr-BI",
  "fr-BJ",
  "fr-BL",
  "fr-CA",
  "fr-CD",
  "fr-CF",
  "fr-CG",
  "fr-CH",
  "fr-CI",
  "fr-CM",
  "fr-DJ",
  "fr-DZ",
  "fr-GA",
  "fr-GF",
  "fr-GN",
  "fr-GP",
  "fr-GQ",
  "fr-HT",
  "fr-KM",
  "fr-LU",
  "fr-MA",
  "fr-MC",
  "fr-MF",
  "fr-MG",
  "fr-ML",
  "fr-MQ",
  "fr-MR",
  "fr-MU",
  "fr-NC",
  "fr-NE",
  "fr-PF",
  "fr-PM",
  "fr-RE",
  "fr-RW",
  "fr-SC",
  "fr-SN",
  "fr-SY",
  "fr-TD",
  "fr-TG",
  "fr-TN",
  "fr-VU",
  "fr-WF",
  "fr-YT",
  "fur",
  "fy",
  "ga",
  "ga-GB",
  "gaa",
  "gd",
  "gl",
  "gn",
  "gsw",
  "gsw-FR",
  "gsw-LI",
  "gu",
  "guz",
  "gv",
  "ha",
  "ha-GH",
  "ha-NE",
  "haw",
  "he",
  "hi",
  "hi-Latn",
  "ho",
  "hr",
  "hr-BA",
  "hsb",
  "ht",
  "hu",
  "hy",
  "hz",
  "ia",
  "id",
  "ie",
  "ig",
  "ii",
  "ik",
  "io",
  "is",
  "it",
  "it-CH",
  "it-SM",
  "it-VA",
  "iu",
  "ja",
  "jgo",
  "jmc",
  "jv",
  "ka",
  "kab",
  "kam",
  "kbd",
  "kbd-TR",
  "kde",
  "kea",
  "kek",
  "kg",
  "kgp",
  "khq",
  "ki",
  "kj",
  "kk",
  "kk-CN",
  "kkj",
  "kl",
  "kln",
  "km",
  "kn",
  "ko",
  "ko-CN",
  "ko-KP",
  "kok",
  "kok-Latn",
  "kr",
  "ks",
  "ks-Deva",
  "ksb",
  "ksf",
  "ksh",
  "ku",
  "ku-Latn-IQ",
  "ku-SY",
  "kv",
  "kw",
  "kxv",
  "kxv-Deva",
  "kxv-Orya",
  "kxv-Telu",
  "ky",
  "la",
  "lag",
  "lb",
  "lg",
  "li",
  "lij",
  "lkt",
  "lld",
  "lmo",
  "ln",
  "ln-AO",
  "ln-CF",
  "ln-CG",
  "lo",
  "lrc",
  "lrc-IQ",
  "lt",
  "lu",
  "luo",
  "luy",
  "lv",
  "mai",
  "mas",
  "mas-TZ",
  "mer",
  "mfe",
  "mg",
  "mgh",
  "mgo",
  "mh",
  "mi",
  "mk",
  "ml",
  "mn",
  "mni",
  "mr",
  "ms",
  "ms-BN",
  "ms-ID",
  "ms-SG",
  "mt",
  "mua",
  "my",
  "mzn",
  "na",
  "naq",
  "nb",
  "nb-SJ",
  "nd",
  "nds",
  "nds-NL",
  "ne",
  "ne-IN",
  "ng",
  "nl",
  "nl-AW",
  "nl-BE",
  "nl-BQ",
  "nl-CW",
  "nl-SR",
  "nl-SX",
  "nmg",
  "nn",
  "nnh",
  "no",
  "nqo",
  "nr",
  "nso",
  "nus",
  "nv",
  "ny",
  "nyn",
  "oc",
  "oc-ES",
  "oj",
  "om",
  "om-KE",
  "or",
  "os",
  "os-RU",
  "pa",
  "pa-PK",
  "pcm",
  "pi",
  "pl",
  "pms",
  "prg",
  "ps",
  "ps-PK",
  "pt",
  "pt-AO",
  "pt-CH",
  "pt-CV",
  "pt-GQ",
  "pt-GW",
  "pt-LU",
  "pt-MO",
  "pt-MZ",
  "pt-PT",
  "pt-ST",
  "pt-TL",
  "qu",
  "qu-BO",
  "qu-EC",
  "quc",
  "raj",
  "rm",
  "rn",
  "ro",
  "ro-MD",
  "rof",
  "ru",
  "ru-BY",
  "ru-KG",
  "ru-KZ",
  "ru-MD",
  "ru-UA",
  "rw",
  "rwk",
  "sa",
  "sah",
  "saq",
  "sat",
  "sbp",
  "sc",
  "scn",
  "sd",
  "sd-IN",
  "se",
  "se-FI",
  "se-SE",
  "seh",
  "ses",
  "sg",
  "shi",
  "shi-Latn",
  "shn",
  "shn-TH",
  "si",
  "sk",
  "sl",
  "sm",
  "smn",
  "sn",
  "so",
  "so-DJ",
  "so-ET",
  "so-KE",
  "sq",
  "sq-MK",
  "sq-XK",
  "sr",
  "sr-BA",
  "sr-Cyrl-ME",
  "sr-Latn",
  "sr-Latn-BA",
  "sr-Latn-XK",
  "sr-ME",
  "sr-XK",
  "ss",
  "st",
  "st-LS",
  "su",
  "suz-Sunu",
  "sv",
  "sv-AX",
  "sv-FI",
  "sw",
  "sw-CD",
  "sw-KE",
  "sw-UG",
  "syr",
  "syr-SY",
  "szl",
  "ta",
  "ta-LK",
  "ta-MY",
  "ta-SG",
  "te",
  "teo",
  "teo-KE",
  "tg",
  "th",
  "ti",
  "ti-ER",
  "tk",
  "tn",
  "tn-BW",
  "to",
  "tok",
  "tr",
  "tr-CY",
  "ts",
  "tt",
  "twq",
  "ty",
  "tyv",
  "tzm",
  "ug",
  "uk",
  "ur",
  "ur-IN",
  "uz",
  "uz-AF",
  "uz-Cyrl",
  "vai",
  "vai-Latn",
  "ve",
  "vec",
  "vi",
  "vmw",
  "vo",
  "vun",
  "wa",
  "wae",
  "wo",
  "xh",
  "xnr",
  "xog",
  "yav",
  "yi",
  "yo",
  "yo-BJ",
  "yrl",
  "yrl-CO",
  "yrl-VE",
  "yue",
  "yue-CN",
  "yue-Hant-CN",
  "yue-MO",
  "za",
  "zgh",
  "zh",
  "zh-HK",
  "zh-Hans-HK",
  "zh-Hans-MO",
  "zh-Hant-MY",
  "zh-MO",
  "zh-MY",
  "zh-SG",
  "zh-TW",
  "zu",
] as const;

/** One of {@link KNOWN_LANGUAGE_TAGS}. */
export type KnownLanguageTag = (typeof KNOWN_LANGUAGE_TAGS)[number];

/**
 * Text in each of the {@link KNOWN_LANGUAGE_TAGS}, which may be missing.  Each
 * property is described with the language its tag names, so that an editor
 * shows it.  `LocalizedText` extends this.
 */
export interface KnownLocalizedText {
  /** Afar */
  readonly aa?: string | undefined;
  /** Abkhazian */
  readonly ab?: string | undefined;
  /** Adyghe */
  readonly ady?: string | undefined;
  /** Adyghe (Jordan) */
  readonly "ady-JO"?: string | undefined;
  /** Adyghe (Türkiye) */
  readonly "ady-TR"?: string | undefined;
  /** Avestan */
  readonly ae?: string | undefined;
  /** Afrikaans */
  readonly af?: string | undefined;
  /** Afrikaans (Namibia) */
  readonly "af-NA"?: string | undefined;
  /** Aghem */
  readonly agq?: string | undefined;
  /** Akan, minimized from `tw` */
  readonly ak?: string | undefined;
  /** Amharic */
  readonly am?: string | undefined;
  /** Aragonese */
  readonly an?: string | undefined;
  /** Arabic, minimized from `ar-EG` */
  readonly ar?: string | undefined;
  /** Arabic (United Arab Emirates) */
  readonly "ar-AE"?: string | undefined;
  /** Arabic (Bahrain) */
  readonly "ar-BH"?: string | undefined;
  /** Arabic (Djibouti) */
  readonly "ar-DJ"?: string | undefined;
  /** Arabic (Algeria) */
  readonly "ar-DZ"?: string | undefined;
  /** Arabic (Western Sahara) */
  readonly "ar-EH"?: string | undefined;
  /** Arabic (Eritrea) */
  readonly "ar-ER"?: string | undefined;
  /** Arabic (Israel) */
  readonly "ar-IL"?: string | undefined;
  /** Arabic (Iraq) */
  readonly "ar-IQ"?: string | undefined;
  /** Arabic (Jordan) */
  readonly "ar-JO"?: string | undefined;
  /** Arabic (Comoros) */
  readonly "ar-KM"?: string | undefined;
  /** Arabic (Kuwait) */
  readonly "ar-KW"?: string | undefined;
  /** Arabic (Lebanon) */
  readonly "ar-LB"?: string | undefined;
  /** Arabic (Libya) */
  readonly "ar-LY"?: string | undefined;
  /** Arabic (Morocco) */
  readonly "ar-MA"?: string | undefined;
  /** Arabic (Mauritania) */
  readonly "ar-MR"?: string | undefined;
  /** Arabic (Oman) */
  readonly "ar-OM"?: string | undefined;
  /** Arabic (Palestinian Territories) */
  readonly "ar-PS"?: string | undefined;
  /** Arabic (Qatar) */
  readonly "ar-QA"?: string | undefined;
  /** Arabic (Saudi Arabia) */
  readonly "ar-SA"?: string | undefined;
  /** Arabic (Sudan) */
  readonly "ar-SD"?: string | undefined;
  /** Arabic (Somalia) */
  readonly "ar-SO"?: string | undefined;
  /** Arabic (South Sudan) */
  readonly "ar-SS"?: string | undefined;
  /** Arabic (Syria) */
  readonly "ar-SY"?: string | undefined;
  /** Arabic (Chad) */
  readonly "ar-TD"?: string | undefined;
  /** Arabic (Tunisia) */
  readonly "ar-TN"?: string | undefined;
  /** Arabic (Yemen) */
  readonly "ar-YE"?: string | undefined;
  /** Assamese */
  readonly as?: string | undefined;
  /** Asu */
  readonly asa?: string | undefined;
  /** Asturian */
  readonly ast?: string | undefined;
  /** Avaric */
  readonly av?: string | undefined;
  /** Aymara */
  readonly ay?: string | undefined;
  /** Azerbaijani, minimized from `az-Latn` */
  readonly az?: string | undefined;
  /** Azerbaijani (Cyrillic) */
  readonly "az-Cyrl"?: string | undefined;
  /** Bashkir */
  readonly ba?: string | undefined;
  /** Baluchi (Latin) */
  readonly "bal-Latn"?: string | undefined;
  /** Basaa */
  readonly bas?: string | undefined;
  /** Belarusian */
  readonly be?: string | undefined;
  /** Belarusian (Taraskievica orthography) */
  readonly "be-tarask"?: string | undefined;
  /** Bemba */
  readonly bem?: string | undefined;
  /** Bena */
  readonly bez?: string | undefined;
  /** Bulgarian */
  readonly bg?: string | undefined;
  /** Haryanvi */
  readonly bgc?: string | undefined;
  /** Bhojpuri */
  readonly bho?: string | undefined;
  /** Bislama */
  readonly bi?: string | undefined;
  /** Anii */
  readonly blo?: string | undefined;
  /** Bambara */
  readonly bm?: string | undefined;
  /** Bengali */
  readonly bn?: string | undefined;
  /** Bangla (India) */
  readonly "bn-IN"?: string | undefined;
  /** Tibetan */
  readonly bo?: string | undefined;
  /** Tibetan (India) */
  readonly "bo-IN"?: string | undefined;
  /** Breton */
  readonly br?: string | undefined;
  /** Bodo */
  readonly brx?: string | undefined;
  /** Bosnian, minimized from `bs-Latn` */
  readonly bs?: string | undefined;
  /** Bosnian (Cyrillic) */
  readonly "bs-Cyrl"?: string | undefined;
  /** Buriat */
  readonly bua?: string | undefined;
  /** Catalan */
  readonly ca?: string | undefined;
  /** Catalan (Andorra) */
  readonly "ca-AD"?: string | undefined;
  /** Catalan (France) */
  readonly "ca-FR"?: string | undefined;
  /** Catalan (Italy) */
  readonly "ca-IT"?: string | undefined;
  /** Catalan (Valencian), minimized from `ca-ES-valencia` */
  readonly "ca-valencia"?: string | undefined;
  /** Chakma */
  readonly ccp?: string | undefined;
  /** Chakma (India) */
  readonly "ccp-IN"?: string | undefined;
  /** Chechen */
  readonly ce?: string | undefined;
  /** Cebuano */
  readonly ceb?: string | undefined;
  /** Chiga */
  readonly cgg?: string | undefined;
  /** Chamorro */
  readonly ch?: string | undefined;
  /** Cherokee */
  readonly chr?: string | undefined;
  /** Central Kurdish */
  readonly ckb?: string | undefined;
  /** Central Kurdish (Iran) */
  readonly "ckb-IR"?: string | undefined;
  /** Corsican */
  readonly co?: string | undefined;
  /** Coptic */
  readonly cop?: string | undefined;
  /** Cree */
  readonly cr?: string | undefined;
  /** Czech */
  readonly cs?: string | undefined;
  /** Swampy Cree */
  readonly csw?: string | undefined;
  /** Church Slavic */
  readonly cu?: string | undefined;
  /** Chuvash */
  readonly cv?: string | undefined;
  /** Welsh */
  readonly cy?: string | undefined;
  /** Danish */
  readonly da?: string | undefined;
  /** Danish (Greenland) */
  readonly "da-GL"?: string | undefined;
  /** Taita */
  readonly dav?: string | undefined;
  /** German */
  readonly de?: string | undefined;
  /** Austrian German */
  readonly "de-AT"?: string | undefined;
  /** German (Belgium) */
  readonly "de-BE"?: string | undefined;
  /** Swiss High German */
  readonly "de-CH"?: string | undefined;
  /** German (Italy) */
  readonly "de-IT"?: string | undefined;
  /** German (Liechtenstein) */
  readonly "de-LI"?: string | undefined;
  /** German (Luxembourg) */
  readonly "de-LU"?: string | undefined;
  /** Zarma */
  readonly dje?: string | undefined;
  /** Dogri */
  readonly doi?: string | undefined;
  /** Lower Sorbian */
  readonly dsb?: string | undefined;
  /** Duala */
  readonly dua?: string | undefined;
  /** Dhivehi */
  readonly dv?: string | undefined;
  /** Jola-Fonyi */
  readonly dyo?: string | undefined;
  /** Dzongkha */
  readonly dz?: string | undefined;
  /** Embu */
  readonly ebu?: string | undefined;
  /** Ewe */
  readonly ee?: string | undefined;
  /** Ewe (Togo) */
  readonly "ee-TG"?: string | undefined;
  /** Modern Greek (1453-) */
  readonly el?: string | undefined;
  /** Greek (Cyprus) */
  readonly "el-CY"?: string | undefined;
  /** Greek (Polytonic) */
  readonly "el-polyton"?: string | undefined;
  /** English */
  readonly en?: string | undefined;
  /** English (world) */
  readonly "en-001"?: string | undefined;
  /** English (Europe) */
  readonly "en-150"?: string | undefined;
  /** English (United Arab Emirates) */
  readonly "en-AE"?: string | undefined;
  /** English (Antigua & Barbuda) */
  readonly "en-AG"?: string | undefined;
  /** English (Anguilla) */
  readonly "en-AI"?: string | undefined;
  /** English (American Samoa) */
  readonly "en-AS"?: string | undefined;
  /** English (Austria) */
  readonly "en-AT"?: string | undefined;
  /** Australian English */
  readonly "en-AU"?: string | undefined;
  /** English (Barbados) */
  readonly "en-BB"?: string | undefined;
  /** English (Belgium) */
  readonly "en-BE"?: string | undefined;
  /** English (Burundi) */
  readonly "en-BI"?: string | undefined;
  /** English (Bermuda) */
  readonly "en-BM"?: string | undefined;
  /** English (Bahamas) */
  readonly "en-BS"?: string | undefined;
  /** English (Botswana) */
  readonly "en-BW"?: string | undefined;
  /** English (Belize) */
  readonly "en-BZ"?: string | undefined;
  /** Canadian English */
  readonly "en-CA"?: string | undefined;
  /** English (Cocos [Keeling] Islands) */
  readonly "en-CC"?: string | undefined;
  /** English (Switzerland) */
  readonly "en-CH"?: string | undefined;
  /** English (Cook Islands) */
  readonly "en-CK"?: string | undefined;
  /** English (Cameroon) */
  readonly "en-CM"?: string | undefined;
  /** English (Christmas Island) */
  readonly "en-CX"?: string | undefined;
  /** English (Cyprus) */
  readonly "en-CY"?: string | undefined;
  /** English (Czechia) */
  readonly "en-CZ"?: string | undefined;
  /** English (Germany) */
  readonly "en-DE"?: string | undefined;
  /** English (Diego Garcia) */
  readonly "en-DG"?: string | undefined;
  /** English (Denmark) */
  readonly "en-DK"?: string | undefined;
  /** English (Dominica) */
  readonly "en-DM"?: string | undefined;
  /** English (Estonia) */
  readonly "en-EE"?: string | undefined;
  /** English (Eritrea) */
  readonly "en-ER"?: string | undefined;
  /** English (Spain) */
  readonly "en-ES"?: string | undefined;
  /** English (Finland) */
  readonly "en-FI"?: string | undefined;
  /** English (Fiji) */
  readonly "en-FJ"?: string | undefined;
  /** English (Falkland Islands) */
  readonly "en-FK"?: string | undefined;
  /** English (Micronesia) */
  readonly "en-FM"?: string | undefined;
  /** English (France) */
  readonly "en-FR"?: string | undefined;
  /** British English */
  readonly "en-GB"?: string | undefined;
  /** English (Grenada) */
  readonly "en-GD"?: string | undefined;
  /** English (Georgia) */
  readonly "en-GE"?: string | undefined;
  /** English (Guernsey) */
  readonly "en-GG"?: string | undefined;
  /** English (Ghana) */
  readonly "en-GH"?: string | undefined;
  /** English (Gibraltar) */
  readonly "en-GI"?: string | undefined;
  /** English (Gambia) */
  readonly "en-GM"?: string | undefined;
  /** English (South Georgia & South Sandwich Islands) */
  readonly "en-GS"?: string | undefined;
  /** English (Guam) */
  readonly "en-GU"?: string | undefined;
  /** English (Guyana) */
  readonly "en-GY"?: string | undefined;
  /** English (Hong Kong SAR China) */
  readonly "en-HK"?: string | undefined;
  /** English (Hungary) */
  readonly "en-HU"?: string | undefined;
  /** English (Indonesia) */
  readonly "en-ID"?: string | undefined;
  /** English (Ireland) */
  readonly "en-IE"?: string | undefined;
  /** English (Israel) */
  readonly "en-IL"?: string | undefined;
  /** English (Isle of Man) */
  readonly "en-IM"?: string | undefined;
  /** English (India) */
  readonly "en-IN"?: string | undefined;
  /** English (British Indian Ocean Territory) */
  readonly "en-IO"?: string | undefined;
  /** English (Italy) */
  readonly "en-IT"?: string | undefined;
  /** English (Jersey) */
  readonly "en-JE"?: string | undefined;
  /** English (Jamaica) */
  readonly "en-JM"?: string | undefined;
  /** English (Japan) */
  readonly "en-JP"?: string | undefined;
  /** English (Kenya) */
  readonly "en-KE"?: string | undefined;
  /** English (Kiribati) */
  readonly "en-KI"?: string | undefined;
  /** English (St. Kitts & Nevis) */
  readonly "en-KN"?: string | undefined;
  /** English (Cayman Islands) */
  readonly "en-KY"?: string | undefined;
  /** English (St. Lucia) */
  readonly "en-LC"?: string | undefined;
  /** English (Liberia) */
  readonly "en-LR"?: string | undefined;
  /** English (Lesotho) */
  readonly "en-LS"?: string | undefined;
  /** English (Lithuania) */
  readonly "en-LT"?: string | undefined;
  /** English (Latvia) */
  readonly "en-LV"?: string | undefined;
  /** English (Madagascar) */
  readonly "en-MG"?: string | undefined;
  /** English (Marshall Islands) */
  readonly "en-MH"?: string | undefined;
  /** English (Macao SAR China) */
  readonly "en-MO"?: string | undefined;
  /** English (Northern Mariana Islands) */
  readonly "en-MP"?: string | undefined;
  /** English (Montserrat) */
  readonly "en-MS"?: string | undefined;
  /** English (Malta) */
  readonly "en-MT"?: string | undefined;
  /** English (Mauritius) */
  readonly "en-MU"?: string | undefined;
  /** English (Maldives) */
  readonly "en-MV"?: string | undefined;
  /** English (Malawi) */
  readonly "en-MW"?: string | undefined;
  /** English (Malaysia) */
  readonly "en-MY"?: string | undefined;
  /** English (Namibia) */
  readonly "en-NA"?: string | undefined;
  /** English (Norfolk Island) */
  readonly "en-NF"?: string | undefined;
  /** English (Nigeria) */
  readonly "en-NG"?: string | undefined;
  /** English (Netherlands) */
  readonly "en-NL"?: string | undefined;
  /** English (Norway) */
  readonly "en-NO"?: string | undefined;
  /** English (Nauru) */
  readonly "en-NR"?: string | undefined;
  /** English (Niue) */
  readonly "en-NU"?: string | undefined;
  /** English (New Zealand) */
  readonly "en-NZ"?: string | undefined;
  /** English (Papua New Guinea) */
  readonly "en-PG"?: string | undefined;
  /** English (Philippines) */
  readonly "en-PH"?: string | undefined;
  /** English (Pakistan) */
  readonly "en-PK"?: string | undefined;
  /** English (Poland) */
  readonly "en-PL"?: string | undefined;
  /** English (Pitcairn Islands) */
  readonly "en-PN"?: string | undefined;
  /** English (Puerto Rico) */
  readonly "en-PR"?: string | undefined;
  /** English (Portugal) */
  readonly "en-PT"?: string | undefined;
  /** English (Palau) */
  readonly "en-PW"?: string | undefined;
  /** English (Romania) */
  readonly "en-RO"?: string | undefined;
  /** English (Rwanda) */
  readonly "en-RW"?: string | undefined;
  /** English (Solomon Islands) */
  readonly "en-SB"?: string | undefined;
  /** English (Seychelles) */
  readonly "en-SC"?: string | undefined;
  /** English (Sudan) */
  readonly "en-SD"?: string | undefined;
  /** English (Sweden) */
  readonly "en-SE"?: string | undefined;
  /** English (Singapore) */
  readonly "en-SG"?: string | undefined;
  /** English (St. Helena) */
  readonly "en-SH"?: string | undefined;
  /** English (Slovenia) */
  readonly "en-SI"?: string | undefined;
  /** English (Slovakia) */
  readonly "en-SK"?: string | undefined;
  /** English (Sierra Leone) */
  readonly "en-SL"?: string | undefined;
  /** English (South Sudan) */
  readonly "en-SS"?: string | undefined;
  /** English (Sint Maarten) */
  readonly "en-SX"?: string | undefined;
  /** English (Eswatini) */
  readonly "en-SZ"?: string | undefined;
  /** English (Turks & Caicos Islands) */
  readonly "en-TC"?: string | undefined;
  /** English (Tokelau) */
  readonly "en-TK"?: string | undefined;
  /** English (Tonga) */
  readonly "en-TO"?: string | undefined;
  /** English (Trinidad & Tobago) */
  readonly "en-TT"?: string | undefined;
  /** English (Tuvalu) */
  readonly "en-TV"?: string | undefined;
  /** English (Tanzania) */
  readonly "en-TZ"?: string | undefined;
  /** English (Ukraine) */
  readonly "en-UA"?: string | undefined;
  /** English (Uganda) */
  readonly "en-UG"?: string | undefined;
  /** English (U.S. Outlying Islands) */
  readonly "en-UM"?: string | undefined;
  /** English (St. Vincent & Grenadines) */
  readonly "en-VC"?: string | undefined;
  /** English (British Virgin Islands) */
  readonly "en-VG"?: string | undefined;
  /** English (U.S. Virgin Islands) */
  readonly "en-VI"?: string | undefined;
  /** English (Vanuatu) */
  readonly "en-VU"?: string | undefined;
  /** English (Samoa) */
  readonly "en-WS"?: string | undefined;
  /** English (South Africa) */
  readonly "en-ZA"?: string | undefined;
  /** English (Zambia) */
  readonly "en-ZM"?: string | undefined;
  /** English (Zimbabwe) */
  readonly "en-ZW"?: string | undefined;
  /** Esperanto */
  readonly eo?: string | undefined;
  /** Spanish */
  readonly es?: string | undefined;
  /** Latin American Spanish */
  readonly "es-419"?: string | undefined;
  /** Spanish (Argentina) */
  readonly "es-AR"?: string | undefined;
  /** Spanish (Bolivia) */
  readonly "es-BO"?: string | undefined;
  /** Spanish (Brazil) */
  readonly "es-BR"?: string | undefined;
  /** Spanish (Belize) */
  readonly "es-BZ"?: string | undefined;
  /** Spanish (Chile) */
  readonly "es-CL"?: string | undefined;
  /** Spanish (Colombia) */
  readonly "es-CO"?: string | undefined;
  /** Spanish (Costa Rica) */
  readonly "es-CR"?: string | undefined;
  /** Spanish (Cuba) */
  readonly "es-CU"?: string | undefined;
  /** Spanish (Dominican Republic) */
  readonly "es-DO"?: string | undefined;
  /** Spanish (Ceuta & Melilla) */
  readonly "es-EA"?: string | undefined;
  /** Spanish (Ecuador) */
  readonly "es-EC"?: string | undefined;
  /** Spanish (Equatorial Guinea) */
  readonly "es-GQ"?: string | undefined;
  /** Spanish (Guatemala) */
  readonly "es-GT"?: string | undefined;
  /** Spanish (Honduras) */
  readonly "es-HN"?: string | undefined;
  /** Spanish (Canary Islands) */
  readonly "es-IC"?: string | undefined;
  /** Mexican Spanish */
  readonly "es-MX"?: string | undefined;
  /** Spanish (Nicaragua) */
  readonly "es-NI"?: string | undefined;
  /** Spanish (Panama) */
  readonly "es-PA"?: string | undefined;
  /** Spanish (Peru) */
  readonly "es-PE"?: string | undefined;
  /** Spanish (Philippines) */
  readonly "es-PH"?: string | undefined;
  /** Spanish (Puerto Rico) */
  readonly "es-PR"?: string | undefined;
  /** Spanish (Paraguay) */
  readonly "es-PY"?: string | undefined;
  /** Spanish (El Salvador) */
  readonly "es-SV"?: string | undefined;
  /** Spanish (United States) */
  readonly "es-US"?: string | undefined;
  /** Spanish (Uruguay) */
  readonly "es-UY"?: string | undefined;
  /** Spanish (Venezuela) */
  readonly "es-VE"?: string | undefined;
  /** Estonian */
  readonly et?: string | undefined;
  /** Basque */
  readonly eu?: string | undefined;
  /** Ewondo */
  readonly ewo?: string | undefined;
  /** Persian */
  readonly fa?: string | undefined;
  /** Dari */
  readonly "fa-AF"?: string | undefined;
  /** Fulah, minimized from `ff-Latn` */
  readonly ff?: string | undefined;
  /** Fula (Adlam) */
  readonly "ff-Adlm"?: string | undefined;
  /** Fula (Adlam, Burkina Faso) */
  readonly "ff-Adlm-BF"?: string | undefined;
  /** Fula (Adlam, Cameroon) */
  readonly "ff-Adlm-CM"?: string | undefined;
  /** Fula (Adlam, Ghana) */
  readonly "ff-Adlm-GH"?: string | undefined;
  /** Fula (Adlam, Gambia) */
  readonly "ff-Adlm-GM"?: string | undefined;
  /** Fula (Adlam, Guinea-Bissau) */
  readonly "ff-Adlm-GW"?: string | undefined;
  /** Fula (Adlam, Liberia) */
  readonly "ff-Adlm-LR"?: string | undefined;
  /** Fula (Adlam, Mauritania) */
  readonly "ff-Adlm-MR"?: string | undefined;
  /** Fula (Adlam, Niger) */
  readonly "ff-Adlm-NE"?: string | undefined;
  /** Fula (Adlam, Nigeria) */
  readonly "ff-Adlm-NG"?: string | undefined;
  /** Fula (Adlam, Sierra Leone) */
  readonly "ff-Adlm-SL"?: string | undefined;
  /** Fula (Adlam, Senegal) */
  readonly "ff-Adlm-SN"?: string | undefined;
  /** Fula (Burkina Faso), minimized from `ff-Latn-BF` */
  readonly "ff-BF"?: string | undefined;
  /** Fula (Cameroon), minimized from `ff-Latn-CM` */
  readonly "ff-CM"?: string | undefined;
  /** Fula (Ghana), minimized from `ff-Latn-GH` */
  readonly "ff-GH"?: string | undefined;
  /** Fula (Gambia), minimized from `ff-Latn-GM` */
  readonly "ff-GM"?: string | undefined;
  /** Fula (Guinea), minimized from `ff-Latn-GN` */
  readonly "ff-GN"?: string | undefined;
  /** Fula (Guinea-Bissau), minimized from `ff-Latn-GW` */
  readonly "ff-GW"?: string | undefined;
  /** Fula (Liberia), minimized from `ff-Latn-LR` */
  readonly "ff-LR"?: string | undefined;
  /** Fula (Mauritania), minimized from `ff-Latn-MR` */
  readonly "ff-MR"?: string | undefined;
  /** Fula (Niger), minimized from `ff-Latn-NE` */
  readonly "ff-NE"?: string | undefined;
  /** Fula (Nigeria), minimized from `ff-Latn-NG` */
  readonly "ff-NG"?: string | undefined;
  /** Fula (Sierra Leone), minimized from `ff-Latn-SL` */
  readonly "ff-SL"?: string | undefined;
  /** Finnish */
  readonly fi?: string | undefined;
  /** Filipino, minimized from `tl` */
  readonly fil?: string | undefined;
  /** Fijian */
  readonly fj?: string | undefined;
  /** Faroese */
  readonly fo?: string | undefined;
  /** Faroese (Denmark) */
  readonly "fo-DK"?: string | undefined;
  /** French */
  readonly fr?: string | undefined;
  /** French (Belgium) */
  readonly "fr-BE"?: string | undefined;
  /** French (Burkina Faso) */
  readonly "fr-BF"?: string | undefined;
  /** French (Burundi) */
  readonly "fr-BI"?: string | undefined;
  /** French (Benin) */
  readonly "fr-BJ"?: string | undefined;
  /** French (St. Barthélemy) */
  readonly "fr-BL"?: string | undefined;
  /** Canadian French */
  readonly "fr-CA"?: string | undefined;
  /** French (Congo - Kinshasa) */
  readonly "fr-CD"?: string | undefined;
  /** French (Central African Republic) */
  readonly "fr-CF"?: string | undefined;
  /** French (Congo - Brazzaville) */
  readonly "fr-CG"?: string | undefined;
  /** Swiss French */
  readonly "fr-CH"?: string | undefined;
  /** French (Côte d’Ivoire) */
  readonly "fr-CI"?: string | undefined;
  /** French (Cameroon) */
  readonly "fr-CM"?: string | undefined;
  /** French (Djibouti) */
  readonly "fr-DJ"?: string | undefined;
  /** French (Algeria) */
  readonly "fr-DZ"?: string | undefined;
  /** French (Gabon) */
  readonly "fr-GA"?: string | undefined;
  /** French (French Guiana) */
  readonly "fr-GF"?: string | undefined;
  /** French (Guinea) */
  readonly "fr-GN"?: string | undefined;
  /** French (Guadeloupe) */
  readonly "fr-GP"?: string | undefined;
  /** French (Equatorial Guinea) */
  readonly "fr-GQ"?: string | undefined;
  /** French (Haiti) */
  readonly "fr-HT"?: string | undefined;
  /** French (Comoros) */
  readonly "fr-KM"?: string | undefined;
  /** French (Luxembourg) */
  readonly "fr-LU"?: string | undefined;
  /** French (Morocco) */
  readonly "fr-MA"?: string | undefined;
  /** French (Monaco) */
  readonly "fr-MC"?: string | undefined;
  /** French (St. Martin) */
  readonly "fr-MF"?: string | undefined;
  /** French (Madagascar) */
  readonly "fr-MG"?: string | undefined;
  /** French (Mali) */
  readonly "fr-ML"?: string | undefined;
  /** French (Martinique) */
  readonly "fr-MQ"?: string | undefined;
  /** French (Mauritania) */
  readonly "fr-MR"?: string | undefined;
  /** French (Mauritius) */
  readonly "fr-MU"?: string | undefined;
  /** French (New Caledonia) */
  readonly "fr-NC"?: string | undefined;
  /** French (Niger) */
  readonly "fr-NE"?: string | undefined;
  /** French (French Polynesia) */
  readonly "fr-PF"?: string | undefined;
  /** French (St. Pierre & Miquelon) */
  readonly "fr-PM"?: string | undefined;
  /** French (Réunion) */
  readonly "fr-RE"?: string | undefined;
  /** French (Rwanda) */
  readonly "fr-RW"?: string | undefined;
  /** French (Seychelles) */
  readonly "fr-SC"?: string | undefined;
  /** French (Senegal) */
  readonly "fr-SN"?: string | undefined;
  /** French (Syria) */
  readonly "fr-SY"?: string | undefined;
  /** French (Chad) */
  readonly "fr-TD"?: string | undefined;
  /** French (Togo) */
  readonly "fr-TG"?: string | undefined;
  /** French (Tunisia) */
  readonly "fr-TN"?: string | undefined;
  /** French (Vanuatu) */
  readonly "fr-VU"?: string | undefined;
  /** French (Wallis & Futuna) */
  readonly "fr-WF"?: string | undefined;
  /** French (Mayotte) */
  readonly "fr-YT"?: string | undefined;
  /** Friulian */
  readonly fur?: string | undefined;
  /** Western Frisian */
  readonly fy?: string | undefined;
  /** Irish */
  readonly ga?: string | undefined;
  /** Irish (United Kingdom) */
  readonly "ga-GB"?: string | undefined;
  /** Ga */
  readonly gaa?: string | undefined;
  /** Scottish Gaelic */
  readonly gd?: string | undefined;
  /** Galician */
  readonly gl?: string | undefined;
  /** Guarani */
  readonly gn?: string | undefined;
  /** Swiss German */
  readonly gsw?: string | undefined;
  /** Swiss German (France) */
  readonly "gsw-FR"?: string | undefined;
  /** Swiss German (Liechtenstein) */
  readonly "gsw-LI"?: string | undefined;
  /** Gujarati */
  readonly gu?: string | undefined;
  /** Gusii */
  readonly guz?: string | undefined;
  /** Manx */
  readonly gv?: string | undefined;
  /** Hausa */
  readonly ha?: string | undefined;
  /** Hausa (Ghana) */
  readonly "ha-GH"?: string | undefined;
  /** Hausa (Niger) */
  readonly "ha-NE"?: string | undefined;
  /** Hawaiian */
  readonly haw?: string | undefined;
  /** Hebrew */
  readonly he?: string | undefined;
  /** Hindi */
  readonly hi?: string | undefined;
  /** Hindi (Latin) */
  readonly "hi-Latn"?: string | undefined;
  /** Hiri Motu */
  readonly ho?: string | undefined;
  /** Croatian */
  readonly hr?: string | undefined;
  /** Croatian (Bosnia & Herzegovina) */
  readonly "hr-BA"?: string | undefined;
  /** Upper Sorbian */
  readonly hsb?: string | undefined;
  /** Haitian */
  readonly ht?: string | undefined;
  /** Hungarian */
  readonly hu?: string | undefined;
  /** Armenian */
  readonly hy?: string | undefined;
  /** Herero */
  readonly hz?: string | undefined;
  /** Interlingua (IALA) */
  readonly ia?: string | undefined;
  /** Indonesian */
  readonly id?: string | undefined;
  /** Interlingue */
  readonly ie?: string | undefined;
  /** Igbo */
  readonly ig?: string | undefined;
  /** Sichuan Yi */
  readonly ii?: string | undefined;
  /** Inupiaq */
  readonly ik?: string | undefined;
  /** Ido */
  readonly io?: string | undefined;
  /** Icelandic */
  readonly is?: string | undefined;
  /** Italian */
  readonly it?: string | undefined;
  /** Italian (Switzerland) */
  readonly "it-CH"?: string | undefined;
  /** Italian (San Marino) */
  readonly "it-SM"?: string | undefined;
  /** Italian (Vatican City) */
  readonly "it-VA"?: string | undefined;
  /** Inuktitut */
  readonly iu?: string | undefined;
  /** Japanese */
  readonly ja?: string | undefined;
  /** Ngomba */
  readonly jgo?: string | undefined;
  /** Machame */
  readonly jmc?: string | undefined;
  /** Javanese */
  readonly jv?: string | undefined;
  /** Georgian */
  readonly ka?: string | undefined;
  /** Kabyle */
  readonly kab?: string | undefined;
  /** Kamba */
  readonly kam?: string | undefined;
  /** Kabardian */
  readonly kbd?: string | undefined;
  /** Kabardian (Türkiye) */
  readonly "kbd-TR"?: string | undefined;
  /** Makonde */
  readonly kde?: string | undefined;
  /** Kabuverdianu */
  readonly kea?: string | undefined;
  /** Qʼeqchiʼ */
  readonly kek?: string | undefined;
  /** Kongo */
  readonly kg?: string | undefined;
  /** Kaingang */
  readonly kgp?: string | undefined;
  /** Koyra Chiini */
  readonly khq?: string | undefined;
  /** Kikuyu */
  readonly ki?: string | undefined;
  /** Kuanyama */
  readonly kj?: string | undefined;
  /** Kazakh, minimized from `kk-Cyrl`, `kk-KZ` */
  readonly kk?: string | undefined;
  /** Kazakh (China), minimized from `kk-Arab` */
  readonly "kk-CN"?: string | undefined;
  /** Kako */
  readonly kkj?: string | undefined;
  /** Kalaallisut */
  readonly kl?: string | undefined;
  /** Kalenjin */
  readonly kln?: string | undefined;
  /** Khmer */
  readonly km?: string | undefined;
  /** Kannada */
  readonly kn?: string | undefined;
  /** Korean */
  readonly ko?: string | undefined;
  /** Korean (China) */
  readonly "ko-CN"?: string | undefined;
  /** Korean (North Korea) */
  readonly "ko-KP"?: string | undefined;
  /** Konkani, minimized from `kok-Deva` */
  readonly kok?: string | undefined;
  /** Konkani (Latin) */
  readonly "kok-Latn"?: string | undefined;
  /** Kanuri */
  readonly kr?: string | undefined;
  /** Kashmiri, minimized from `ks-Arab` */
  readonly ks?: string | undefined;
  /** Kashmiri (Devanagari) */
  readonly "ks-Deva"?: string | undefined;
  /** Shambala */
  readonly ksb?: string | undefined;
  /** Bafia */
  readonly ksf?: string | undefined;
  /** Colognian */
  readonly ksh?: string | undefined;
  /** Kurdish, minimized from `ku-Latn`, `ku-TR` */
  readonly ku?: string | undefined;
  /** Kurdish (Latin, Iraq) */
  readonly "ku-Latn-IQ"?: string | undefined;
  /** Kurdish (Syria), minimized from `ku-Latn-SY` */
  readonly "ku-SY"?: string | undefined;
  /** Komi */
  readonly kv?: string | undefined;
  /** Cornish */
  readonly kw?: string | undefined;
  /** Kuvi, minimized from `kxv-Latn` */
  readonly kxv?: string | undefined;
  /** Kuvi (Devanagari) */
  readonly "kxv-Deva"?: string | undefined;
  /** Kuvi (Odia) */
  readonly "kxv-Orya"?: string | undefined;
  /** Kuvi (Telugu) */
  readonly "kxv-Telu"?: string | undefined;
  /** Kirghiz */
  readonly ky?: string | undefined;
  /** Latin */
  readonly la?: string | undefined;
  /** Langi */
  readonly lag?: string | undefined;
  /** Luxembourgish */
  readonly lb?: string | undefined;
  /** Ganda */
  readonly lg?: string | undefined;
  /** Limburgan */
  readonly li?: string | undefined;
  /** Ligurian */
  readonly lij?: string | undefined;
  /** Lakota */
  readonly lkt?: string | undefined;
  /** Ladin */
  readonly lld?: string | undefined;
  /** Lombard */
  readonly lmo?: string | undefined;
  /** Lingala */
  readonly ln?: string | undefined;
  /** Lingala (Angola) */
  readonly "ln-AO"?: string | undefined;
  /** Lingala (Central African Republic) */
  readonly "ln-CF"?: string | undefined;
  /** Lingala (Congo - Brazzaville) */
  readonly "ln-CG"?: string | undefined;
  /** Lao */
  readonly lo?: string | undefined;
  /** Northern Luri */
  readonly lrc?: string | undefined;
  /** Northern Luri (Iraq) */
  readonly "lrc-IQ"?: string | undefined;
  /** Lithuanian */
  readonly lt?: string | undefined;
  /** Luba-Katanga */
  readonly lu?: string | undefined;
  /** Luo */
  readonly luo?: string | undefined;
  /** Luyia */
  readonly luy?: string | undefined;
  /** Latvian */
  readonly lv?: string | undefined;
  /** Maithili */
  readonly mai?: string | undefined;
  /** Masai */
  readonly mas?: string | undefined;
  /** Masai (Tanzania) */
  readonly "mas-TZ"?: string | undefined;
  /** Meru */
  readonly mer?: string | undefined;
  /** Morisyen */
  readonly mfe?: string | undefined;
  /** Malagasy */
  readonly mg?: string | undefined;
  /** Makhuwa-Meetto */
  readonly mgh?: string | undefined;
  /** Metaʼ */
  readonly mgo?: string | undefined;
  /** Marshallese */
  readonly mh?: string | undefined;
  /** Maori */
  readonly mi?: string | undefined;
  /** Macedonian */
  readonly mk?: string | undefined;
  /** Malayalam */
  readonly ml?: string | undefined;
  /** Mongolian */
  readonly mn?: string | undefined;
  /** Manipuri, minimized from `mni-Beng` */
  readonly mni?: string | undefined;
  /** Marathi */
  readonly mr?: string | undefined;
  /** Malay (macrolanguage) */
  readonly ms?: string | undefined;
  /** Malay (Brunei) */
  readonly "ms-BN"?: string | undefined;
  /** Malay (Indonesia) */
  readonly "ms-ID"?: string | undefined;
  /** Malay (Singapore) */
  readonly "ms-SG"?: string | undefined;
  /** Maltese */
  readonly mt?: string | undefined;
  /** Mundang */
  readonly mua?: string | undefined;
  /** Burmese */
  readonly my?: string | undefined;
  /** Mazanderani */
  readonly mzn?: string | undefined;
  /** Nauru */
  readonly na?: string | undefined;
  /** Nama */
  readonly naq?: string | undefined;
  /** Norwegian Bokmål */
  readonly nb?: string | undefined;
  /** Norwegian Bokmål (Svalbard & Jan Mayen) */
  readonly "nb-SJ"?: string | undefined;
  /** North Ndebele */
  readonly nd?: string | undefined;
  /** Low German */
  readonly nds?: string | undefined;
  /** Low Saxon */
  readonly "nds-NL"?: string | undefined;
  /** Nepali (macrolanguage) */
  readonly ne?: string | undefined;
  /** Nepali (India) */
  readonly "ne-IN"?: string | undefined;
  /** Ndonga */
  readonly ng?: string | undefined;
  /** Dutch */
  readonly nl?: string | undefined;
  /** Dutch (Aruba) */
  readonly "nl-AW"?: string | undefined;
  /** Flemish */
  readonly "nl-BE"?: string | undefined;
  /** Dutch (Caribbean Netherlands) */
  readonly "nl-BQ"?: string | undefined;
  /** Dutch (Curaçao) */
  readonly "nl-CW"?: string | undefined;
  /** Dutch (Suriname) */
  readonly "nl-SR"?: string | undefined;
  /** Dutch (Sint Maarten) */
  readonly "nl-SX"?: string | undefined;
  /** Kwasio */
  readonly nmg?: string | undefined;
  /** Norwegian Nynorsk */
  readonly nn?: string | undefined;
  /** Ngiemboon */
  readonly nnh?: string | undefined;
  /** Norwegian */
  readonly no?: string | undefined;
  /** N’Ko */
  readonly nqo?: string | undefined;
  /** South Ndebele */
  readonly nr?: string | undefined;
  /** Northern Sotho */
  readonly nso?: string | undefined;
  /** Nuer */
  readonly nus?: string | undefined;
  /** Navajo */
  readonly nv?: string | undefined;
  /** Chichewa */
  readonly ny?: string | undefined;
  /** Nyankole */
  readonly nyn?: string | undefined;
  /** Occitan (post 1500) */
  readonly oc?: string | undefined;
  /** Occitan (Spain) */
  readonly "oc-ES"?: string | undefined;
  /** Ojibwa */
  readonly oj?: string | undefined;
  /** Oromo */
  readonly om?: string | undefined;
  /** Oromo (Kenya) */
  readonly "om-KE"?: string | undefined;
  /** Oriya (macrolanguage) */
  readonly or?: string | undefined;
  /** Iron Ossetic */
  readonly os?: string | undefined;
  /** Ossetic (Russia) */
  readonly "os-RU"?: string | undefined;
  /** Panjabi, minimized from `pa-Guru` */
  readonly pa?: string | undefined;
  /** Punjabi (Pakistan), minimized from `pa-Arab` */
  readonly "pa-PK"?: string | undefined;
  /** Nigerian Pidgin */
  readonly pcm?: string | undefined;
  /** Pali */
  readonly pi?: string | undefined;
  /** Polish */
  readonly pl?: string | undefined;
  /** Piedmontese */
  readonly pms?: string | undefined;
  /** Prussian */
  readonly prg?: string | undefined;
  /** Pushto */
  readonly ps?: string | undefined;
  /** Pashto (Pakistan) */
  readonly "ps-PK"?: string | undefined;
  /** Portuguese */
  readonly pt?: string | undefined;
  /** Portuguese (Angola) */
  readonly "pt-AO"?: string | undefined;
  /** Portuguese (Switzerland) */
  readonly "pt-CH"?: string | undefined;
  /** Portuguese (Cape Verde) */
  readonly "pt-CV"?: string | undefined;
  /** Portuguese (Equatorial Guinea) */
  readonly "pt-GQ"?: string | undefined;
  /** Portuguese (Guinea-Bissau) */
  readonly "pt-GW"?: string | undefined;
  /** Portuguese (Luxembourg) */
  readonly "pt-LU"?: string | undefined;
  /** Portuguese (Macao SAR China) */
  readonly "pt-MO"?: string | undefined;
  /** Portuguese (Mozambique) */
  readonly "pt-MZ"?: string | undefined;
  /** European Portuguese */
  readonly "pt-PT"?: string | undefined;
  /** Portuguese (São Tomé & Príncipe) */
  readonly "pt-ST"?: string | undefined;
  /** Portuguese (Timor-Leste) */
  readonly "pt-TL"?: string | undefined;
  /** Quechua */
  readonly qu?: string | undefined;
  /** Quechua (Bolivia) */
  readonly "qu-BO"?: string | undefined;
  /** Quechua (Ecuador) */
  readonly "qu-EC"?: string | undefined;
  /** Kʼicheʼ */
  readonly quc?: string | undefined;
  /** Rajasthani */
  readonly raj?: string | undefined;
  /** Romansh */
  readonly rm?: string | undefined;
  /** Rundi */
  readonly rn?: string | undefined;
  /** Romanian */
  readonly ro?: string | undefined;
  /** Moldavian */
  readonly "ro-MD"?: string | undefined;
  /** Rombo */
  readonly rof?: string | undefined;
  /** Russian */
  readonly ru?: string | undefined;
  /** Russian (Belarus) */
  readonly "ru-BY"?: string | undefined;
  /** Russian (Kyrgyzstan) */
  readonly "ru-KG"?: string | undefined;
  /** Russian (Kazakhstan) */
  readonly "ru-KZ"?: string | undefined;
  /** Russian (Moldova) */
  readonly "ru-MD"?: string | undefined;
  /** Russian (Ukraine) */
  readonly "ru-UA"?: string | undefined;
  /** Kinyarwanda */
  readonly rw?: string | undefined;
  /** Rwa */
  readonly rwk?: string | undefined;
  /** Sanskrit */
  readonly sa?: string | undefined;
  /** Yakut */
  readonly sah?: string | undefined;
  /** Samburu */
  readonly saq?: string | undefined;
  /** Santali, minimized from `sat-Olck` */
  readonly sat?: string | undefined;
  /** Sangu */
  readonly sbp?: string | undefined;
  /** Sardinian */
  readonly sc?: string | undefined;
  /** Sicilian */
  readonly scn?: string | undefined;
  /** Sindhi, minimized from `sd-Arab` */
  readonly sd?: string | undefined;
  /** Sindhi (India), minimized from `sd-Deva` */
  readonly "sd-IN"?: string | undefined;
  /** Northern Sami */
  readonly se?: string | undefined;
  /** Northern Sami (Finland) */
  readonly "se-FI"?: string | undefined;
  /** Northern Sami (Sweden) */
  readonly "se-SE"?: string | undefined;
  /** Sena */
  readonly seh?: string | undefined;
  /** Koyraboro Senni */
  readonly ses?: string | undefined;
  /** Sango */
  readonly sg?: string | undefined;
  /** Tachelhit, minimized from `shi-Tfng` */
  readonly shi?: string | undefined;
  /** Tachelhit (Latin) */
  readonly "shi-Latn"?: string | undefined;
  /** Shan */
  readonly shn?: string | undefined;
  /** Shan (Thailand) */
  readonly "shn-TH"?: string | undefined;
  /** Sinhala */
  readonly si?: string | undefined;
  /** Slovak */
  readonly sk?: string | undefined;
  /** Slovenian */
  readonly sl?: string | undefined;
  /** Samoan */
  readonly sm?: string | undefined;
  /** Inari Sami */
  readonly smn?: string | undefined;
  /** Shona */
  readonly sn?: string | undefined;
  /** Somali */
  readonly so?: string | undefined;
  /** Somali (Djibouti) */
  readonly "so-DJ"?: string | undefined;
  /** Somali (Ethiopia) */
  readonly "so-ET"?: string | undefined;
  /** Somali (Kenya) */
  readonly "so-KE"?: string | undefined;
  /** Albanian */
  readonly sq?: string | undefined;
  /** Albanian (North Macedonia) */
  readonly "sq-MK"?: string | undefined;
  /** Albanian (Kosovo) */
  readonly "sq-XK"?: string | undefined;
  /** Serbian, minimized from `sr-Cyrl` */
  readonly sr?: string | undefined;
  /** Serbian (Bosnia & Herzegovina), minimized from `sr-Cyrl-BA` */
  readonly "sr-BA"?: string | undefined;
  /** Serbian (Cyrillic, Montenegro) */
  readonly "sr-Cyrl-ME"?: string | undefined;
  /** Serbian (Latin), minimized from `sh` */
  readonly "sr-Latn"?: string | undefined;
  /** Serbian (Latin, Bosnia & Herzegovina) */
  readonly "sr-Latn-BA"?: string | undefined;
  /** Serbian (Latin, Kosovo) */
  readonly "sr-Latn-XK"?: string | undefined;
  /** Montenegrin, minimized from `sr-Latn-ME` */
  readonly "sr-ME"?: string | undefined;
  /** Serbian (Kosovo), minimized from `sr-Cyrl-XK` */
  readonly "sr-XK"?: string | undefined;
  /** Swati */
  readonly ss?: string | undefined;
  /** Southern Sotho */
  readonly st?: string | undefined;
  /** Southern Sotho (Lesotho) */
  readonly "st-LS"?: string | undefined;
  /** Sundanese, minimized from `su-Latn` */
  readonly su?: string | undefined;
  /** Sunwar (Sunuwar) */
  readonly "suz-Sunu"?: string | undefined;
  /** Swedish */
  readonly sv?: string | undefined;
  /** Swedish (Åland Islands) */
  readonly "sv-AX"?: string | undefined;
  /** Swedish (Finland) */
  readonly "sv-FI"?: string | undefined;
  /** Swahili (macrolanguage) */
  readonly sw?: string | undefined;
  /** Congo Swahili */
  readonly "sw-CD"?: string | undefined;
  /** Swahili (Kenya) */
  readonly "sw-KE"?: string | undefined;
  /** Swahili (Uganda) */
  readonly "sw-UG"?: string | undefined;
  /** Syriac */
  readonly syr?: string | undefined;
  /** Syriac (Syria) */
  readonly "syr-SY"?: string | undefined;
  /** Silesian */
  readonly szl?: string | undefined;
  /** Tamil */
  readonly ta?: string | undefined;
  /** Tamil (Sri Lanka) */
  readonly "ta-LK"?: string | undefined;
  /** Tamil (Malaysia) */
  readonly "ta-MY"?: string | undefined;
  /** Tamil (Singapore) */
  readonly "ta-SG"?: string | undefined;
  /** Telugu */
  readonly te?: string | undefined;
  /** Teso */
  readonly teo?: string | undefined;
  /** Teso (Kenya) */
  readonly "teo-KE"?: string | undefined;
  /** Tajik */
  readonly tg?: string | undefined;
  /** Thai */
  readonly th?: string | undefined;
  /** Tigrinya */
  readonly ti?: string | undefined;
  /** Tigrinya (Eritrea) */
  readonly "ti-ER"?: string | undefined;
  /** Turkmen */
  readonly tk?: string | undefined;
  /** Tswana */
  readonly tn?: string | undefined;
  /** Tswana (Botswana) */
  readonly "tn-BW"?: string | undefined;
  /** Tonga (Tonga Islands) */
  readonly to?: string | undefined;
  /** Toki Pona */
  readonly tok?: string | undefined;
  /** Turkish */
  readonly tr?: string | undefined;
  /** Turkish (Cyprus) */
  readonly "tr-CY"?: string | undefined;
  /** Tsonga */
  readonly ts?: string | undefined;
  /** Tatar */
  readonly tt?: string | undefined;
  /** Tasawaq */
  readonly twq?: string | undefined;
  /** Tahitian */
  readonly ty?: string | undefined;
  /** Tuvinian */
  readonly tyv?: string | undefined;
  /** Central Atlas Tamazight */
  readonly tzm?: string | undefined;
  /** Uighur */
  readonly ug?: string | undefined;
  /** Ukrainian */
  readonly uk?: string | undefined;
  /** Urdu */
  readonly ur?: string | undefined;
  /** Urdu (India) */
  readonly "ur-IN"?: string | undefined;
  /** Uzbek, minimized from `uz-Latn` */
  readonly uz?: string | undefined;
  /** Uzbek (Afghanistan), minimized from `uz-Arab` */
  readonly "uz-AF"?: string | undefined;
  /** Uzbek (Cyrillic) */
  readonly "uz-Cyrl"?: string | undefined;
  /** Vai, minimized from `vai-Vaii` */
  readonly vai?: string | undefined;
  /** Vai (Latin) */
  readonly "vai-Latn"?: string | undefined;
  /** Venda */
  readonly ve?: string | undefined;
  /** Venetian */
  readonly vec?: string | undefined;
  /** Vietnamese */
  readonly vi?: string | undefined;
  /** Makhuwa */
  readonly vmw?: string | undefined;
  /** Volapük */
  readonly vo?: string | undefined;
  /** Vunjo */
  readonly vun?: string | undefined;
  /** Walloon */
  readonly wa?: string | undefined;
  /** Walser */
  readonly wae?: string | undefined;
  /** Wolof */
  readonly wo?: string | undefined;
  /** Xhosa */
  readonly xh?: string | undefined;
  /** Kangri */
  readonly xnr?: string | undefined;
  /** Soga */
  readonly xog?: string | undefined;
  /** Yangben */
  readonly yav?: string | undefined;
  /** Yiddish */
  readonly yi?: string | undefined;
  /** Yoruba */
  readonly yo?: string | undefined;
  /** Yoruba (Benin) */
  readonly "yo-BJ"?: string | undefined;
  /** Nheengatu */
  readonly yrl?: string | undefined;
  /** Nheengatu (Colombia) */
  readonly "yrl-CO"?: string | undefined;
  /** Nheengatu (Venezuela) */
  readonly "yrl-VE"?: string | undefined;
  /** Cantonese, minimized from `yue-Hant` */
  readonly yue?: string | undefined;
  /** Cantonese (China), minimized from `yue-Hans` */
  readonly "yue-CN"?: string | undefined;
  /** Cantonese (Traditional, China) */
  readonly "yue-Hant-CN"?: string | undefined;
  /** Cantonese (Macao SAR China), minimized from `yue-Hant-MO` */
  readonly "yue-MO"?: string | undefined;
  /** Zhuang */
  readonly za?: string | undefined;
  /** Standard Moroccan Tamazight */
  readonly zgh?: string | undefined;
  /** Chinese, minimized from `zh-Hans` */
  readonly zh?: string | undefined;
  /** Chinese (Hong Kong SAR China), minimized from `zh-Hant-HK` */
  readonly "zh-HK"?: string | undefined;
  /** Chinese (Simplified, Hong Kong SAR China) */
  readonly "zh-Hans-HK"?: string | undefined;
  /** Chinese (Simplified, Macao SAR China) */
  readonly "zh-Hans-MO"?: string | undefined;
  /** Chinese (Traditional, Malaysia) */
  readonly "zh-Hant-MY"?: string | undefined;
  /** Chinese (Macao SAR China), minimized from `zh-Hant-MO` */
  readonly "zh-MO"?: string | undefined;
  /** Chinese (Malaysia), minimized from `zh-Hans-MY` */
  readonly "zh-MY"?: string | undefined;
  /** Chinese (Singapore), minimized from `zh-Hans-SG` */
  readonly "zh-SG"?: string | undefined;
  /** Chinese (Taiwan), minimized from `zh-Hant` */
  readonly "zh-TW"?: string | undefined;
  /** Zulu */
  readonly zu?: string | undefined;
}
