import { createHash } from 'node:crypto';
import { TRAINING_FORMAT, trainingAdapter } from '../worker/processor/adapters/training';

export const encode = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const metric = (weight, unit = 'kg') => ({ reps: 8, weight, unit });
const set = (id, weight, unit) => ({ id, metrics: metric(weight, unit) });
const move = (id, sets) => ({ id, exerciseId: 'press', sets });

// Synthetic source with its own schema. The two people deliberately reuse
// exercise IDs and set IDs. A decoder must use the source subject scope.
export function source(weight = 20, comment = 'synthetic private note') {
  return {
    format: 'fictional-diary-v1', version: 1,
    people: [{ id: 'alpha', name: 'Synthetic One' }, { id: 'beta', name: 'Synthetic Two' }],
    exercises: [{ id: 'press', subjectId: 'alpha' }, { id: 'press', subjectId: 'beta' }],
    programs: [{ id: 'p', subjectId: 'alpha', phases: [{ id: 'phase' }],
      days: [{ id: 'day', phaseId: 'phase', exercises: [move('program-move', [set('set', 90)])] }] }],
    occurrences: [{ id: 'w', date: '2026-10-14', subjectId: 'alpha',
      programId: 'p', dayId: 'day', plan: [move('scheduled', [set('set', 25)])] }],
    sessions: [
      { id: 's', subjectId: 'alpha', programId: 'p', occurrenceId: 'w', date: '2026-10-14',
        status: 'completed', frozenPlan: [move('frozen', [set('set', 25)])],
        fact: [move('fact', [{ ...set('set', weight, 'lb'), planSetId: 'set', comment }])] },
      { id: 's', subjectId: 'beta', programId: null, occurrenceId: null, date: '2026-10-15',
        status: 'completed', frozenPlan: null, fact: [move('fact', [{ ...set('set', 15), planSetId: null }])] },
    ],
    measures: 2,
  };
}

const independentPaths = Object.freeze({
  subjects: '/people', subjectIdentity: '/people/*/id', subjectReference: '/sessions/*/subjectId',
  exercises: '/exercises', exerciseIdentity: '/exercises/*/id', exerciseReference: '/sessions/*/fact/*/exerciseId',
  programs: '/programs', phases: '/programs/*/phases', days: '/programs/*/days',
  programExercises: '/programs/*/days/*/exercises', programSets: '/programs/*/days/*/exercises/*/sets',
  sourcePrescriptions: '/programs/*/days/*/exercises/*/sets/*/metrics/weight',
  occurrences: '/occurrences', occurrenceIdentity: '/occurrences/*/id', occurrenceReference: '/sessions/*/occurrenceId',
  occurrencePlan: '/occurrences/*/plan', planQuantity: '/occurrences/*/plan/*/sets/*/metrics/weight',
  planUnit: '/occurrences/*/plan/*/sets/*/metrics/unit',
  sessions: '/sessions', sessionDate: '/sessions/*/date', completionState: '/sessions/*/status',
  frozenPlan: '/sessions/*/frozenPlan', fact: '/sessions/*/fact',
  factQuantity: '/sessions/*/fact/*/sets/*/metrics/weight', factUnit: '/sessions/*/fact/*/sets/*/metrics/unit',
});

// Recorded reply stands on its own. Its evidence is checked against the
// fixture assertions above and never used as an input to the reference decoder.
export function modelProposal() {
  return { kind: 'mezfit.ai-adapter-proposal', schemaVersion: 1, versionPath: '/version',
    targetContract: 'SourceImportPackageV1', mappings: [
      ['completionState', '/sessions/*/status'], ['days', '/programs/*/days'],
      ['exerciseIdentity', '/exercises/*/id'], ['exerciseReference', '/sessions/*/fact/*/exerciseId'],
      ['exercises', '/exercises'], ['fact', '/sessions/*/fact'], ['factQuantity', '/sessions/*/fact/*/sets/*/metrics/weight'],
      ['factUnit', '/sessions/*/fact/*/sets/*/metrics/unit'], ['frozenPlan', '/sessions/*/frozenPlan'],
      ['occurrenceIdentity', '/occurrences/*/id'], ['occurrencePlan', '/occurrences/*/plan'],
      ['occurrenceReference', '/sessions/*/occurrenceId'], ['occurrences', '/occurrences'],
      ['phases', '/programs/*/phases'], ['planQuantity', '/occurrences/*/plan/*/sets/*/metrics/weight'],
      ['planUnit', '/occurrences/*/plan/*/sets/*/metrics/unit'], ['programExercises', '/programs/*/days/*/exercises'],
      ['programSets', '/programs/*/days/*/exercises/*/sets'], ['programs', '/programs'],
      ['sessionDate', '/sessions/*/date'], ['sessions', '/sessions'],
      ['sourcePrescriptions', '/programs/*/days/*/exercises/*/sets/*/metrics/weight'],
      ['subjectIdentity', '/people/*/id'], ['subjectReference', '/sessions/*/subjectId'], ['subjects', '/people'],
    ].map(([role, path]) => ({ role, path })),
  };
}

const metrics = (weight, unit) => [8, weight, unit, null, null, null, null];
const trainingPackage = (json, inputSha256) => trainingAdapter.parse({ json, inputSha256 }).sourcePackage;
function decodeFixture(bytes, fingerprint) {
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (data.format !== 'fictional-diary-v1' || data.version !== 1) throw Error('FIXTURE_VERSION');
  const key = (owner, id) => id === null ? null : owner + ':' + id;
  const quantities = set => metrics(set.metrics.weight, set.metrics.unit);
  const plan = (owner, scope, value) => value?.map(move => [
    key(owner, move.id), key(owner, move.exerciseId), null,
    move.sets.map(set => [key(owner, scope + ':' + set.id), null, quantities(set)]),
  ]) ?? null;
  return trainingPackage({
    format: TRAINING_FORMAT,
    people: data.people.map(person => [person.id, person.name]),
    exercises: data.exercises.map(exercise => [key(exercise.subjectId, exercise.id), 'Synthetic press', 'load']),
    templates: data.programs.map(program => [key(program.subjectId, program.id), program.subjectId,
      program.phases.map(phase => [key(program.subjectId, phase.id), 'Phase']),
      program.days.map(day => [key(program.subjectId, day.id), key(program.subjectId, day.phaseId),
        day.exercises.map(move => [key(program.subjectId, move.id), key(program.subjectId, move.exerciseId),
          move.sets.map(set => [key(program.subjectId, set.id), set.metrics.reps, set.metrics.weight, set.metrics.unit])])]),
    ]),
    appointments: data.occurrences.map(workout => [key(workout.subjectId, workout.id), workout.subjectId,
      key(workout.subjectId, workout.programId), key(workout.subjectId, workout.dayId), workout.date,
      plan(workout.subjectId, 'occurrence', workout.plan)]),
    history: data.sessions.map(session => {
      if (session.status !== 'completed') throw Error('FIXTURE_STATUS');
      const owner = session.subjectId;
      return [key(owner, session.id), owner, key(owner, session.programId), key(owner, session.occurrenceId),
        session.date, plan(owner, 'frozen', session.frozenPlan), session.fact.map(move => [
          key(owner, move.id), key(owner, move.exerciseId),
          move.sets.map(set => [key(owner, set.id), key(owner, set.planSetId === null ? null : 'frozen:' + set.planSetId), quantities(set)]),
        ])];
    }),
    measures: data.measures,
  }, fingerprint);
}

export function goldenFixture() {
  const bytes = encode(source(21, 'independent golden')).buffer;
  const fingerprint = createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
  const expectedPackage = trainingPackage({
    format: TRAINING_FORMAT,
    people: [['alpha', 'Synthetic One'], ['beta', 'Synthetic Two']],
    exercises: [['alpha:press', 'Synthetic press', 'load'], ['beta:press', 'Synthetic press', 'load']],
    templates: [['alpha:p', 'alpha', [['alpha:phase', 'Phase']],
      [['alpha:day', 'alpha:phase', [['alpha:program-move', 'alpha:press', [['alpha:set', 8, 90, 'kg']]]]]]]],
    appointments: [['alpha:w', 'alpha', 'alpha:p', 'alpha:day', '2026-10-14',
      [['alpha:scheduled', 'alpha:press', null, [['alpha:occurrence:set', null, [8, 25, 'kg', null, null, null, null]]]]]]],
    history: [
      ['alpha:s', 'alpha', 'alpha:p', 'alpha:w', '2026-10-14',
        [['alpha:frozen', 'alpha:press', null, [['alpha:frozen:set', null, [8, 25, 'kg', null, null, null, null]]]]],
        [['alpha:fact', 'alpha:press', [['alpha:set', 'alpha:frozen:set', [8, 21, 'lb', null, null, null, null]]]]]],
      ['beta:s', 'beta', null, null, '2026-10-15', null,
        [['beta:fact', 'beta:press', [['beta:set', null, [8, 15, 'kg', null, null, null, null]]]]]],
    ],
    measures: 2,
  }, fingerprint);
  return { bytes, versionPath: '/version', expectedPaths: independentPaths, decodeFixture, expectedPackage };
}
