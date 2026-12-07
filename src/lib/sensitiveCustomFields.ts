const sensitiveCustomFieldPatterns = [
  /\b(religion|religious|faith|beliefs?|church|denomination|catholic|protestant|christian|muslim|islam|jewish|judaism|hindu|buddhist|atheist|agnostic|religi[oö]n|religi[oö]s|glaube|kirche|konfession|katholisch|evangelisch|religieux|croyance|eglise|[eé]glise|catholique|religi[oó]n|creencia|iglesia|cat[oó]lic[oa]|religione|fede|chiesa|geloof|kerk|religia|wiara|ko[sś]ci[oó][lł]|katolik|religi[aã]o|cren[cç]a|igreja|tro|kyrka|kirke|uskonto|n[aá]bo[zž]enstv[ií]|credin[tț][aă]|vall[aá]s)\b/i,
  /\b(health|medical|diagnosis|diagnoses|disability|disabled|illness|disease|medication|mental health|depression|cancer|diabetes|pregnant|pregnancy|gesundheit|krankheit|medizin|behinderung|schwanger|sant[eé]|m[eé]dical|maladie|handicap|enceinte|salud|m[eé]dic[oa]|enfermedad|discapacidad|embaraz|salute|malattia|disabilit[aà]|gezondheid|ziekte|handicap|zdrowie|choroba|niepe[lł]nosprawno[sś][cć]|sa[uú]de|doen[cç]a|h[aä]lsa|sjukdom|helse|sykdom|terveys|zdrav[ií]|nemoc|s[aă]n[aă]tate|eg[eé]szs[eé]g)\b/i,
  /\b(family|marital|married|divorced|divorce|widow|widowed|spouse|husband|wife|children|kids|single parent|familie|verheiratet|geschieden|verwitwet|ehepartner|kinder|famille|mari[eé]|divorc[eé]|veuf|veuve|enfants|familia|casad[oa]|divorciad[oa]|viud[oa]|hijos|famiglia|sposat[oa]|divorziat[oa]|figli|gezin|getrouwd|gescheiden|kinderen|rodzina|[zż]onat|zam[eę][zż]na|rozwiedz|dzieci|fam[ií]lia|casad[oa]|filhos|familj|gift|skild|barn|perhe|rodina|csal[aá]d)\b/i,
  /\b(language|languages|mother tongue|native tongue|english|spanish|french|german|portuguese|mandarin|arabic|korean|japanese|sprache|muttersprache|langue|langue maternelle|idioma|lengua|lingua|taal|moedertaal|j[eę]zyk|l[ií]ngua|spr[aå]k|sprog|kieli|jazyk|limb[aă]|nyelv)\b/i,
  /\b(ethnicity|ethnic|race|racial|ancestry|nationality|national origin|african|asian|hispanic|latino|latina|caucasian|ethni[ek]|herkunft|staatsangeh[oö]rigkeit|nationalit[aä]t|origine|ethnique|nationalit[eé]|etnia|raza|nacionalidad|origen|etnicit[aà]|nazionalit[aà]|etniciteit|afkomst|nationaliteit|narodowo[sś][cć]|pochodzenie|etniczn|etnia|nacionalidade|etnicitet|ursprung|kansallisuus|n[aá]rodnost|etnie|nemzetis[eé]g)\b/i,
]

export function hasSensitiveCustomFieldText(text: string): boolean {
  const normalized = text.normalize('NFKC').replace(/[-_\s]+/g, ' ')
  return sensitiveCustomFieldPatterns.some((pattern) =>
    pattern.test(normalized)
  )
}
