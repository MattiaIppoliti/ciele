/**
 * Copy of the documentation home page. Everything else on it (the title and
 * description of each card) comes from the page the card opens, so it is
 * translated with that page. Kept here by hand: `translate:docs` covers MDX,
 * `meta.json` and Fumadocs' own labels only.
 */
export interface HomeStrings {
  title: string;
  description: string;
  start: string;
  api: string;
  steps: string;
  areas: string;
  connect: string;
  run: string;
  agents: string;
  agentsText: string;
}

const strings: Record<string, HomeStrings> = {
  en: {
    title: 'Ciele documentation',
    description: 'Build AI Assistants that answer from your own sources. Test them, publish them, and see how they perform.',
    start: 'Get started',
    api: 'API Reference',
    steps: 'Your first Assistant',
    areas: 'Choose where to start',
    connect: 'Connect it up',
    run: 'Run it with your team',
    agents: 'Read these docs from your AI client',
    agentsText: 'This site has a public MCP server that searches and reads the documentation. It needs no key.',
  },
  it: {
    title: 'Documentazione di Ciele',
    description: 'Crea Assistenti AI che rispondono a partire dalle tue fonti. Testali, pubblicali e guarda come lavorano.',
    start: 'Inizia',
    api: 'Riferimento API',
    steps: 'Il tuo primo Assistente',
    areas: 'Scegli da dove partire',
    connect: 'Collegalo',
    run: 'Gestiscilo con il tuo team',
    agents: 'Leggi queste pagine dal tuo client AI',
    agentsText: 'Questo sito ha un server MCP pubblico che cerca e legge la documentazione. Non serve una chiave.',
  },
  es: {
    title: 'Documentación de Ciele',
    description: 'Crea asistentes de IA que responden a partir de tus propias fuentes. Pruébalos, publícalos y observa cómo funcionan.',
    start: 'Empezar',
    api: 'Referencia de la API',
    steps: 'Tu primer asistente',
    areas: 'Elige por dónde empezar',
    connect: 'Conéctalo',
    run: 'Gestiónalo con tu equipo',
    agents: 'Lee esta documentación desde tu cliente de IA',
    agentsText: 'Este sitio tiene un servidor MCP público que busca y lee la documentación. No necesita clave.',
  },
  fr: {
    title: 'Documentation Ciele',
    description: 'Créez des assistants IA qui répondent à partir de vos propres sources. Testez-les, publiez-les et suivez leurs résultats.',
    start: 'Commencer',
    api: "Référence de l'API",
    steps: 'Votre premier assistant',
    areas: 'Choisissez par où commencer',
    connect: 'Connecter',
    run: 'Gérer avec votre équipe',
    agents: 'Lisez cette documentation depuis votre client IA',
    agentsText: 'Ce site propose un serveur MCP public qui recherche et lit la documentation. Aucune clé nécessaire.',
  },
  de: {
    title: 'Ciele-Dokumentation',
    description: 'Erstellen Sie KI-Assistenten, die aus Ihren eigenen Quellen antworten. Testen und veröffentlichen Sie sie und sehen Sie, wie sie arbeiten.',
    start: 'Loslegen',
    api: 'API-Referenz',
    steps: 'Ihr erster Assistent',
    areas: 'Wählen Sie Ihren Einstieg',
    connect: 'Verbinden',
    run: 'Mit Ihrem Team betreiben',
    agents: 'Diese Dokumentation im KI-Client lesen',
    agentsText: 'Diese Website hat einen öffentlichen MCP-Server, der die Dokumentation durchsucht und liest. Ein Schlüssel ist nicht nötig.',
  },
};

export function homeStrings(lang: string): HomeStrings {
  return strings[lang] ?? strings.en;
}
