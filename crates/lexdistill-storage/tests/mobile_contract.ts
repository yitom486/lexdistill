import assert from 'node:assert/strict';
import { intervals, loadDeck, queueAt, rate, receipt, starterCards } from '../../../apps/web/src/mobile/deck.ts';

const input = JSON.parse(process.argv[2]!);
if (input === null) {
  console.log(JSON.stringify(starterCards));
} else {
  const cards = loadDeck(input.deck);
  assert.equal(cards.length, starterCards.length);
  const first = cards[0]!;
  assert.equal(first.id, starterCards[0]!.id);
  if (input.preview) {
    assert.equal(intervals.parse(input.preview).GOOD, 600000);
    console.log(JSON.stringify(rate(first, 'GOOD', 1000)));
  } else {
    assert.deepEqual(receipt(input.saved, first.id, 1), first);
    assert.equal(queueAt(cards, 600999).next, 601000);
    assert.equal(queueAt(cards, 601000).due[0]?.id, first.id);
    console.log(true);
  }
}
