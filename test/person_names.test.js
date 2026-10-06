'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  looksTransliterated,
  sameIdentity,
  assignPersonTargets,
  reconcileAuditReplacements,
  nameShape,
  surnameFor,
} = require('../src/personNames');

const UZ_RULES = {
  nameExamples: ['Азиз', 'Шахноза', 'Дилшод', 'Мадина', 'Жасур', 'Саида', 'Отабек', 'Нилуфар'],
  surnameExamples: ['Каримов', 'Раҳмонова', 'Турсунов', 'Юлдашева'],
};

test('a name merely rewritten in another script is not a localized name', () => {
  assert.equal(looksTransliterated('Zygmunt Majewski', 'Зигмунт Майевский'), true);
  assert.equal(looksTransliterated('Agata Borowska', 'Агата Боровска'), true);
  assert.equal(looksTransliterated('Zygmunt Majewski', 'Азиз Каримов'), false);
});

test('inflections of one name are the same identity, two people are not', () => {
  assert.equal(sameIdentity('Беата', 'Беатадан'), true);
  assert.equal(sameIdentity('Beata', 'Beaty'), true);
  assert.equal(sameIdentity('Милена', 'Беата'), false);
});

test('transliterated targets are replaced with real local names', () => {
  const plan = assignPersonTargets([
    { mentions: ['Zygmunt Majewski', 'Zygmunta Majewskiego'], target: 'Зигмунт Майевский' },
  ], UZ_RULES);
  assert.equal(plan.persons.length, 1);
  assert.notEqual(plan.persons[0].target, 'Зигмунт Майевский');
  assert.equal(plan.changes[0].reason, 'transliterated');
});

test('two different people never share one name', () => {
  const plan = assignPersonTargets([
    { mentions: ['Milena'], target: 'Нилуфар' },
    { mentions: ['Beata'], target: 'Нилуфар' },
    { mentions: ['Edyta'], target: 'Саида' },
  ], UZ_RULES);
  const targets = plan.persons.map(p => p.target);
  assert.equal(new Set(targets).size, targets.length);
  assert.ok(plan.changes.some(c => c.reason === 'collision'));
});

test('a person keeps the shape of the name the page uses', () => {
  const plan = assignPersonTargets([
    { mentions: ['Zygmunt Majewski'], target: 'Зигмунт Майевский' },
  ], UZ_RULES);
  assert.equal(plan.persons[0].target.split(/\s+/).length, 2);
});

test('the finished-copy audit cannot merge two people into one name', () => {
  const { replacements, merges } = reconcileAuditReplacements([
    { from: 'Милена', to: 'Нилуфар', kind: 'person' },
    { from: 'Беата', to: 'Нилуфар', kind: 'person' },
    { from: 'Варшава', to: 'Тошкент', kind: 'geo' },
  ], [], UZ_RULES);
  assert.equal(merges, 1);
  const persons = replacements.filter(r => r.kind === 'person');
  assert.equal(new Set(persons.map(r => r.to)).size, 2);
  assert.equal(replacements.filter(r => r.kind === 'geo').length, 1);
});

test('the audit may still normalize inflections of the same person', () => {
  const { replacements, merges } = reconcileAuditReplacements([
    { from: 'Беата', to: 'Мадина', kind: 'person' },
    { from: 'Беатадан', to: 'Мадина', kind: 'person' },
  ], [], UZ_RULES);
  assert.equal(merges, 0);
  assert.equal(replacements.length, 2);
  assert.ok(replacements.every(r => r.to === 'Мадина'));
});

test('an identity the plan already assigned is not renamed again', () => {
  const { replacements } = reconcileAuditReplacements(
    [{ from: 'Мадина', to: 'Гулнора', kind: 'person' }],
    ['Мадина'],
    UZ_RULES,
  );
  assert.equal(replacements.length, 0);
});

test('the shape of a name is read from its most complete mention', () => {
  assert.equal(nameShape(['Merkely Béla', 'Merkely Béla professzort', 'Merkely Béla:']), 'full');
  assert.equal(nameShape(['Georgina Balla']), 'full');
  assert.equal(nameShape(['Anna K.']), 'initial');
  assert.equal(nameShape(['Anna']), 'first');
  assert.equal(nameShape(['Dr. Kowalski']), 'first');
});

test('feminine surnames are derived from the pool', () => {
  assert.equal(surnameFor('Каримов', 'female'), 'Каримова');
  assert.equal(surnameFor('Каримова', 'male'), 'Каримов');
  assert.equal(surnameFor('Kowalski', 'female'), 'Kowalska');
  assert.equal(surnameFor('Novák', 'female'), 'Novák');
});

test('a person written with first name and surname keeps a surname of their gender (job sjXPbZh7IJgY)', () => {
  const rules = { nameExamples: ['Алишер', 'Гулнора'], surnameExamples: ['Каримов', 'Раҳимов', 'Усманов'] };
  const plan = assignPersonTargets([
    { mentions: ['Merkely Béla', 'Merkely Béla professzort'], target: 'Жасур Раҳимов', gender: 'male' },
    { mentions: ['Benedek Gábor'], target: 'Алишер', gender: 'male' },
    { mentions: ['Georgina Balla'], target: 'Гулнора', gender: 'female' },
    { mentions: ['Anna'], target: 'Мадина', gender: 'female' },
  ], rules);
  const byMention = Object.fromEntries(plan.persons.map(p => [p.mentions[0], p.target]));
  assert.equal(byMention['Merkely Béla'], 'Жасур Раҳимов');
  assert.match(byMention['Benedek Gábor'], /^Алишер \S+ов$/);
  assert.match(byMention['Georgina Balla'], /^Гулнора \S+ова$/);
  assert.equal(byMention['Anna'], 'Мадина');
  // A surname already in the plan is not handed to a second person first.
  assert.notEqual(byMention['Benedek Gábor'].split(' ')[1], 'Раҳимов');
  assert.ok(plan.changes.some(c => c.reason === 'surname-missing'));
});

test('a replacement for a transliterated woman is a woman', () => {
  const plan = assignPersonTargets([
    { mentions: ['Agata Borowska'], target: 'Агата Боровска', gender: 'female' },
  ], UZ_RULES);
  const [first, last] = plan.persons[0].target.split(' ');
  assert.ok(['Шахноза', 'Мадина', 'Саида'].includes(first), first);
  assert.match(last, /(ова|ева)$/);
});
