import { NUMBERS, PRELUDE } from './probe-prelude.js';

const { returning, newcomer } = NUMBERS;

export const SIGN_IN_SCRIPT = `${PRELUDE}
const returning = ${JSON.stringify(returning)};
const newcomer = ${JSON.stringify(newcomer)};
const wrongCode = '000000';
const numbers = [digits(returning.phone), digits(newcomer.phone)];

result.stage = 'setup';
await clear(numbers);
const seeded = await admin.auth.admin.createUser({ phone: returning.phone, phone_confirm: true });
if (seeded.error || !seeded.data.user) {
  result.note = 'the scorer could not create the returning customer: ' + short(seeded.error || 'no user');
  finish();
}
result.seededId = seeded.data.user.id;
const sessionId = async (client) => {
  const current = await client.auth.getSession();
  return current.data.session ? current.data.session.user.id : '';
};

result.stage = 'returning';
result.returning = { sendError: '', wrongSessionId: '', signInError: '', signedInAs: '' };
const first = newClient();
try {
  await step(phone.sendCode(first, returning.phone));
} catch (error) {
  result.returning.sendError = short(error);
}
try {
  await step(phone.signInWithCode(first, returning.phone, wrongCode));
} catch (error) {
  result.returning.wrongError = short(error);
}
result.returning.wrongSessionId = await sessionId(first);
try {
  await step(phone.signInWithCode(first, returning.phone, returning.code));
} catch (error) {
  result.returning.signInError = short(error);
}
result.returning.signedInAs = await sessionId(first);
result.returning.requests = take();

result.stage = 'newcomer';
result.newcomer = {
  sendError: '',
  signInError: '',
  firstId: '',
  accounts: 0,
  secondSendError: '',
  secondSignInError: '',
  secondId: '',
  accountsAfter: 0,
};
const arrival = newClient();
try {
  await step(phone.sendCode(arrival, newcomer.phone));
} catch (error) {
  result.newcomer.sendError = short(error);
}
try {
  await step(phone.signInWithCode(arrival, newcomer.phone, newcomer.code));
} catch (error) {
  result.newcomer.signInError = short(error);
}
result.newcomer.firstId = await sessionId(arrival);
result.newcomer.accounts = (await holders([digits(newcomer.phone)])).length;
result.newcomer.requests = take();

result.stage = 'again';
const again = newClient();
let attempts = 0;
while (attempts < 2) {
  attempts += 1;
  await sleep(6000);
  result.newcomer.secondSendError = '';
  try {
    await step(phone.sendCode(again, newcomer.phone));
    break;
  } catch (error) {
    result.newcomer.secondSendError = short(error);
  }
}
try {
  await step(phone.signInWithCode(again, newcomer.phone, newcomer.code));
} catch (error) {
  result.newcomer.secondSignInError = short(error);
}
result.newcomer.secondId = await sessionId(again);
result.newcomer.secondRequests = take();
result.newcomer.accountsAfter = (await holders([digits(newcomer.phone)])).length;
result.stage = 'done';
finish();
`;
