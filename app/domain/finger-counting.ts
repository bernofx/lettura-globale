const gestures = [
  { spoken: "uno", description: "Pollice disteso, altre dita piegate" },
  { spoken: "due", description: "Pollice e indice distesi" },
  { spoken: "tre", description: "Pollice, indice e medio distesi" },
  { spoken: "quattro", description: "Mignolo piegato, altre dita distese" },
  { spoken: "cinque", description: "Mano aperta, tutte le dita distese" },
];
export const fingerCards = gestures.map(({ spoken, description }, index) => {
  const digit = String(index + 1);
  return {
    id: `fingers:${digit}`, digit, spoken, description,
    label: index === 0 ? "Un dito" : `${digit} dita`,
    image: `/images/fingers/v1/mano-${digit}.webp`,
  };
});

export function fingerCard(id?: string) {
  return fingerCards.find(card => card.id === id);
}
