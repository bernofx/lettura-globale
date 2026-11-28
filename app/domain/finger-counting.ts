const names = ["uno", "due", "tre", "quattro", "cinque"];
export const fingerCards = names.map((spoken, index) => {
  const digit = String(index + 1);
  return {
    id: `fingers:${digit}`, digit, spoken,
    label: index === 0 ? "Un dito" : `${digit} dita`,
    image: `/images/fingers/v1/mano-${digit}.webp`,
  };
});

export function fingerCard(id?: string) {
  return fingerCards.find(card => card.id === id);
}
