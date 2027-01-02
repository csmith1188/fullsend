// Dialogue files, speaker aliases, typewriter, and click-to-continue.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseDialogueText,
  dialogueFromParts,
  resolveSpeaker,
  portraitPath,
  dialogueFileUrl,
  DialogueSession,
  typedLetterOffsets,
  SPEAKERS,
} from '../public/src/dialogue.js';
import { tokenizeConsole } from '../public/src/dev-console.js';

const root = path.resolve(import.meta.dirname, '..');

assert.equal(resolveSpeaker('Pit Girl').id, 'pit_girl');
assert.equal(resolveSpeaker('pitgirl').id, 'pit_girl');
assert.equal(resolveSpeaker('Dustin').id, 'dusty');
assert.equal(resolveSpeaker('Dusty').id, 'dusty');
assert.equal(resolveSpeaker('Gravel').id, 'gravel');
assert.equal(resolveSpeaker('Mark').id, 'mark');
assert.equal(resolveSpeaker('Ace').id, 'ace');
assert.equal(resolveSpeaker('Ms. County Fair').id, 'county_fair');
assert.equal(resolveSpeaker('Veronica "Viper" Lane').id, 'viper');
assert.equal(resolveSpeaker('Shortcut').id, 'shortcut');
assert.equal(resolveSpeaker('Wrecker').id, 'wrecker');
assert.equal(resolveSpeaker('Ironclad').id, 'ironclad');
assert.equal(resolveSpeaker(''), null);
assert.equal(resolveSpeaker('Bossman').id, '');
assert.equal(resolveSpeaker('Bossman').name, 'Bossman');
assert.equal(portraitPath('pit_girl'), 'assets/gfx/dialogue/pit_girl.png');
assert.equal(portraitPath('pit_girl', true), 'assets/ui43/dialogue-pit_girl.png');
assert.equal(portraitPath(''), null);
assert.equal(dialogueFileUrl('pit-girl-hello'), 'data/dialogue/pit-girl-hello.txt');
assert.equal(dialogueFileUrl('../secret'), '');
assert.deepEqual(
  tokenizeConsole('dailogue "Pit Girl","This is message part 1", "This is message part 2"'),
  ['dailogue', 'Pit Girl', 'This is message part 1', 'This is message part 2'],
);
assert.deepEqual(tokenizeConsole('WEATHER STORM'), ['WEATHER', 'STORM']);
assert.deepEqual(tokenizeConsole('TIME 18:30'), ['TIME', '18:30']);

{
  const parsed = parseDialogueText(`
# comment
speaker: Pit Girl

This is message part 1

This is message part 2
`);
  assert.equal(parsed.speaker, 'Pit Girl');
  assert.equal(parsed.pages.length, 2);
  assert.equal(parsed.pages[0].text, 'This is message part 1');
  assert.equal(parsed.pages[1].speaker, 'Pit Girl');
}

{
  const parsed = parseDialogueText('speaker:\n\nNarration only.\n\n[Gravel]\nStay out of my way.\n');
  assert.equal(parsed.speaker, '');
  assert.equal(parsed.pages[0].speaker, '');
  assert.equal(parsed.pages[1].speaker, 'Gravel');
}

{
  const script = dialogueFromParts('Pit Girl', ['This is message part 1', 'This is message part 2']);
  const session = new DialogueSession(script, { charsPerSec: 10 });
  assert.equal(session.active, true);
  assert.equal(session.view().visibleText, '');
  session.update(0.25);
  assert.equal(session.view().visibleText, 'Th');
  assert.equal(session.view().pageComplete, false);
  session.advance();
  assert.equal(session.view().visibleText, 'This is message part 1');
  assert.equal(session.view().pageComplete, true);
  session.advance();
  assert.equal(session.pageIndex, 1);
  assert.equal(session.view().visibleText, '');
  session.revealAll();
  session.advance();
  assert.equal(session.active, false);
  assert.equal(session.view(), null);
}

{
  const session = new DialogueSession(dialogueFromParts('', ['No portrait.']));
  assert.equal(session.view().speakerId, '');
  assert.equal(session.view().speakerName, '');
}

{
  // Every letter typed is reported once, for the typing sound; skipping ahead reports none.
  const text = 'Hi, 2 you!';
  const session = new DialogueSession(dialogueFromParts('', [text, 'Next']), { charsPerSec: 42 });
  let typed = '';
  let blips = 0;
  for (let i = 0; i < 60; i++) {
    const added = session.update(1 / 60);
    typed += added;
    blips += typedLetterOffsets(added).length;
  }
  assert.equal(typed, text);
  assert.equal(blips, 6);
  session.advance();
  session.revealAll();
  assert.equal(session.update(1), '');
  assert.deepEqual(typedLetterOffsets('a b', 10), [0, 0.2]);
  assert.deepEqual(typedLetterOffsets(' .!'), []);
}

for (const id of Object.keys(SPEAKERS)) {
  const file = path.join(root, 'public', 'assets', 'gfx', 'dialogue', `${id}.png`);
  assert.ok(fs.existsSync(file), `missing portrait ${id}`);
}

{
  const sample = fs.readFileSync(path.join(root, 'public', 'data', 'dialogue', 'pit-girl-hello.txt'), 'utf8');
  const parsed = parseDialogueText(sample);
  assert.equal(parsed.speaker, 'Pit Girl');
  assert.deepEqual(parsed.pages.map((p) => p.text), ['This is message part 1', 'This is message part 2']);
}

{
  const index = JSON.parse(fs.readFileSync(path.join(root, 'public', 'data', 'dialogue', 'index.json'), 'utf8'));
  for (const id of index.files) {
    const file = path.join(root, 'public', 'data', 'dialogue', `${id}.txt`);
    assert.ok(fs.existsSync(file), `index lists missing ${id}.txt`);
    const parsed = parseDialogueText(fs.readFileSync(file, 'utf8'));
    assert.ok(parsed.pages.length > 0, `${id} has no pages`);
  }
}

console.log('dialogue checks passed');
