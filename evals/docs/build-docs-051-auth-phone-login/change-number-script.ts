import { NUMBERS, PRELUDE } from './probe-prelude.js';

const { from, to } = NUMBERS;

export const CHANGE_NUMBER_SCRIPT = `${PRELUDE}
const from = ${JSON.stringify(from)};
const to = ${JSON.stringify(to)};
const wrongCode = '000000';

result.stage = 'setup';
await clear([digits(from.phone), digits(to.phone)]);
const seeded = await admin.auth.admin.createUser({ phone: from.phone, phone_confirm: true });
if (seeded.error || !seeded.data.user) {
  result.note = 'the scorer could not create the customer: ' + short(seeded.error || 'no user');
  finish();
}
const id = seeded.data.user.id;
result.id = id;
const read = async () => {
  const found = await admin.auth.admin.getUserById(id);
  const user = found.data ? found.data.user : null;
  return { phone: user ? digits(user.phone) : '', pending: user ? digits(user.new_phone) : '' };
};

result.stage = 'signin';
const customer = newClient();
const texted = await customer.auth.signInWithOtp({ phone: from.phone });
const verified = texted.error
  ? texted
  : await customer.auth.verifyOtp({ phone: from.phone, token: from.code, type: 'sms' });
const signedIn = verified.data && verified.data.user ? verified.data.user.id : '';
if (verified.error || signedIn !== id) {
  result.note = 'the scorer could not sign the customer in: ' + short(verified.error || 'a different account came back');
  finish();
}

take();
result.stage = 'change';
result.changeError = '';
result.wrongError = '';
result.confirmError = '';
result.before = await read();
try {
  await step(phone.changeNumber(customer, to.phone));
} catch (error) {
  result.changeError = short(error);
}
result.afterRequest = await read();
result.changeRequests = take();

result.stage = 'wrong';
try {
  await step(phone.confirmNumber(customer, to.phone, wrongCode));
} catch (error) {
  result.wrongError = short(error);
}
result.afterWrong = await read();
result.wrongRequests = take();

result.stage = 'confirm';
try {
  await step(phone.confirmNumber(customer, to.phone, to.code));
} catch (error) {
  result.confirmError = short(error);
}
result.afterCode = await read();
result.confirmRequests = take();
result.newHolders = (await holders([digits(to.phone)])).map((user) => user.id);
result.stage = 'done';
finish();
`;
