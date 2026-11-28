/** Built-in objection playbook: instant, no AI call needed. Honest lines only — no fake offers or pressure. */
export interface PlaybookEntry {
  objection: string;
  tanglish: string;
  english: string;
  ask: string;
}

export const PLAYBOOK: PlaybookEntry[] = [
  {
    objection: "Price is too high",
    tanglish: "Puriyudhu sir, idhu periya decision. Price-ku ulla enna enna include aagudhu-nu breakup-oda kaatren, appo compare panna easy-a irukkum.",
    english: "I understand, sir, this is a big decision. Let me show you the price breakup and what's included, so it's easy to compare.",
    ask: "Unga comfortable budget range evlo sir?",
  },
  {
    objection: "I need to discuss with family",
    tanglish: "Kandippa sir, family-oda decide panradhu thaan correct. Avangalum varra mathiri oru site visit plan pannalaama?",
    english: "Of course, sir, deciding with family is right. Shall we plan a visit so they can see it too?",
    ask: "Family-la yaar yaar decide pannuvaanga sir? Avangalukku edhu mukkiyam?",
  },
  {
    objection: "I'm comparing with other projects",
    tanglish: "Compare panradhu nalladhu sir. Neenga paakura project-la edhu pidichirukku-nu sonna, namma project-la adhu eppadi irukku-nu honest-a solren.",
    english: "Comparing is smart, sir. Tell me what you liked there and I'll honestly show how ours compares.",
    ask: "Unga top 3 must-haves enna sir?",
  },
  {
    objection: "Not now, maybe later",
    tanglish: "Seri sir, no problem. Unga plan eppo-nu therinja, adhukku munnaadi correct time-la thirumba call panren.",
    english: "Sure, sir, no problem. If I know your timeline, I'll call back at the right time.",
    ask: "Approximate-a eppo move panna plan sir? 3 months, 6 months?",
  },
  {
    objection: "Just send details on WhatsApp",
    tanglish: "Kandippa ippove anupparen sir. Unga requirement-ku correct-aana details mattum anuppa, 2 nimisham rendu question kekkalaama?",
    english: "Sure, sending now, sir. So I send only what fits you, can I ask two quick questions?",
    ask: "Budget-um preferred location-um sollunga sir?",
  },
  {
    objection: "Loan / EMI is a worry",
    tanglish: "Neraya customers-kku idhe doubt irukkum sir. Namma bank tie-ups-oda unga EMI evlo varum-nu exact-a calculate panni solren.",
    english: "Many customers have the same concern, sir. Let me work out your exact EMI with our bank tie-ups.",
    ask: "Monthly EMI evlo varaikkum comfortable sir?",
  },
  {
    objection: "Location is too far",
    tanglish: "Puriyudhu sir. Unga office/school-la irundhu actual travel time evlo-nu check panni solren; site visit-la neengale paakalaam.",
    english: "Understood, sir. Let me check the actual travel time from your office or school; you can also see it on a visit.",
    ask: "Daily enga travel pannuveenga sir?",
  },
  {
    objection: "I'm just enquiring",
    tanglish: "No problem sir, enquire panradhu thaan first step. Unga requirement sonna, useful information mattum share panren.",
    english: "No problem, sir, enquiring is the first step. Tell me your requirement and I'll share only useful information.",
    ask: "Edhukkaaga paakreenga sir, own use-a illa investment-a?",
  },
];
