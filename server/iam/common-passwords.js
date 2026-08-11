// The bundled list of common passwords (identity-access design: Credentials
// Store "Hashing"; decision G233; Code modules `server/iam/common-passwords.js`).
//
// A frozen Set of a few hundred lower-cased entries, with no dependency:
// well-known leaked and keyboard passwords, short ones (which the length
// rule already refuses) and the longer variants that pass the length rules
// and are refused only by this list. checkPasswordPolicy compares the
// lower-cased password against it.
// @spec IAM-PWD-005

const ENTRIES = [
  // Short classics (already refused by the 12-character minimum).
  '123456', 'password', '12345678', 'qwerty', '123456789', '12345', '1234', '111111', '1234567', 'dragon',
  '123123', 'baseball', 'abc123', 'football', 'monkey', 'letmein', '696969', 'shadow', 'master', '666666',
  'qwertyuiop', '123321', 'mustang', '1234567890', 'michael', '654321', 'superman', '1qaz2wsx', '7777777', '121212',
  '000000', 'qazwsx', '123qwe', 'killer', 'trustno1', 'jordan', 'jennifer', 'zxcvbnm', 'asdfgh', 'hunter',
  'buster', 'soccer', 'harley', 'batman', 'andrew', 'tigger', 'sunshine', 'iloveyou', 'charlie', 'robert',
  'thomas', 'hockey', 'ranger', 'daniel', 'starwars', '112233', 'george', 'computer', 'michelle', 'jessica',
  'pepper', '1111', 'zxcvbn', '555555', '11111111', '131313', 'freedom', '777777', 'pass', 'maggie',
  '159753', 'aaaaaa', 'ginger', 'princess', 'joshua', 'cheese', 'amanda', 'summer', 'love', 'ashley',
  'nicole', 'chelsea', 'biteme', 'matthew', 'access', 'yankees', '987654321', 'dallas', 'austin', 'thunder',
  'taylor', 'matrix', 'welcome', 'admin', 'login', 'passw0rd', 'password1', 'password123', 'qwerty123', 'iloveyou1',
  '1q2w3e4r', '1q2w3e4r5t', 'abcd1234', 'zaq12wsx', 'football1', 'baseball1', 'welcome1', 'admin123', 'root', 'toor',
  'changeme', 'secret', 'test', 'test123', 'guest', 'default', 'master123', 'hello', 'hello123', 'flower',
  'lovely', 'angel', 'babygirl', 'butterfly', 'purple', 'samsung', 'apple', 'google', 'internet', 'whatever',
  'nothing', 'letmein1', 'pokemon', 'naruto', 'minecraft', 'fortnite', 'liverpool', 'arsenal', 'barcelona', 'realmadrid',
  'p@ssw0rd', 'p@ssword', 'qwe123', 'asdf1234', 'qwer1234', 'zxcv1234', 'princess1', 'sunshine1', 'superman1', 'batman1',
  'charlie1', 'jordan23', 'michael1', 'jessica1', 'chocolate', 'cookie', 'banana', 'orange', 'summer1', 'spring',
  'winter', 'autumn', 'hannah', 'jasmine', 'secret1', 'qwertyu', 'asdfghjkl', 'zxcvbnm1', '1q2w3e', 'q1w2e3r4',
  // Longer variants: 12 characters or more, refused only by this list.
  'password1234', 'password12345', 'password123456', 'qwertyuiop123', 'qwerty123456', '123456789012', '1234567890123', '12345678910', 'iloveyou1234', 'iloveyouforever',
  'passwordpassword', 'letmeinletmein', 'welcome12345', 'welcome123456', 'administrator', 'administrator1', 'changeme1234', 'changemenow123', 'qwertyqwerty', 'asdfghjkl123',
  'zxcvbnm12345', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'qazwsxedcrfv', 'qweasdzxc123', 'abcdefghijkl', 'abcdef123456', 'aaaaaaaaaaaa', '111111111111', '000000000000',
  '123123123123', '121212121212', '987654321000', 'trustno1trustno1', 'superman1234', 'batman123456', 'football1234', 'baseball1234', 'monkey123456', 'dragon123456',
  'sunshine1234', 'princess1234', 'starwars1234', 'liverpool1234', 'letmein12345', 'passw0rd1234', 'p@ssw0rd1234', 'p@ssword1234', 'password!234', 'welcome2024!',
  'summer2024!!', 'correcthorsebatterystaple', 'iloveyou12345', 'mypassword123', 'mysecretpassword', 'secretpassword', 'supersecret123', 'thisismypassword', 'passwordispassword', 'letmein123456',
  'hellohello123', 'loveyou123456', 'q1w2e3r4t5y6', '1a2b3c4d5e6f', 'asdfasdfasdf', 'qwerasdfzxcv', 'zaq1xsw2cde3', '1234qwerasdf', 'qwer1234asdf', 'abc123abc123',
  'computer1234', 'internet1234', 'michael12345', 'jennifer1234', 'basketball12', 'basketball123', 'footballfootball', 'chocolate123', 'butterfly123', 'spiderman123',
  'pokemon12345', 'minecraft123', 'fortnite1234', 'playstation1', 'playstation2', 'playstation3', 'playstation4', 'playstation5', 'xboxlive1234', 'starwars12345',
  'harrypotter1', 'harrypotter12', 'harrypotter123', 'manchesterunited', 'manchester123', 'liverpoolfc1', 'chelseafc1234', 'arsenalfc1234', 'barcelona123', 'realmadrid123',
  'newyork12345', 'california123', '1qaz!qaz1qaz', '!qaz2wsx3edc', 'qwertyuiopasdf', 'asdfghjklqwer', 'zxcvbnmasdfgh', 'welcomewelcome', 'adminadmin123', 'administrator123',
  'rootroot1234', 'testtest1234', 'guestguest12', 'default12345', 'changeme12345', 'password2020', 'password2021', 'password2022', 'password2023', 'password2024',
  'password2025', 'password2026', 'welcome2020!', 'welcome2021!', 'springtime2024', 'summertime123', 'wintertime123', 'januarypassword', 'letmeinplease', 'pleaseletmein',
  'opensesame123', 'iloveyoubaby', 'iloveyoumore', 'iloveyoutoo1', 'trustnoone123', 'nopassword123', 'blahblahblah', 'whatever1234', 'nothing12345', 'something123',
  'hellokitty123', 'sweetheart123', 'sunflower123', 'rainbow12345', 'dragonball123', 'lovelove1234', 'babygirl1234', 'princess12345', 'angel1234567', 'jesus1234567',
  'jesuschrist1', 'godisgood123', 'blessed12345', 'michael123456', 'qwerty1234567', '1234567890qwerty', 'abcdefg12345', 'abcdefgh1234', 'abcd12345678', 'a1b2c3d4e5f6',
  'zxcvbnm123456', 'asdf12345678', 'qwer12345678', 'passw0rd!234', 'password!123', 'password@123', 'password#123', 'p4ssw0rd1234', 'pa55word1234', 'p@55w0rd1234',
  'welcome@1234', 'admin@123456', 'australia123', 'canada123456', 'london123456', 'chicago12345', 'toronto12345', 'winter2024!!', 'autumn2024!!', 'spring2024!!',
  'qwertyuiop1234', 'qwertyuiop12345', '1234567890abc', 'abc1234567890', '123456abcdef', 'abcdef1234567', 'password0000', 'password1111', 'password9999', 'iloveyou2024',
  'letmein2024!', 'welcome2025!', 'welcome2026!', 'summer2025!!', 'summer2026!!', 'changeme2024', 'changeme2025', 'changeme2026', 'mypassword1234', 'newpassword123',
  'newpassword1234', 'oldpassword123', 'temppassword1', 'temporary1234', 'password.1234', 'password_1234', 'password-1234', 'qwerty_123456', 'qwerty-123456', 'welcome_12345',
];

/** Object.freeze does not stop a Set's own mutators, so they throw instead. */
function readOnlySet(values) {
  const set = new Set(values);
  const refuse = () => {
    throw new TypeError('COMMON_PASSWORDS is read-only');
  };
  Object.defineProperties(set, { add: { value: refuse }, delete: { value: refuse }, clear: { value: refuse } });
  return Object.freeze(set);
}

/** The bundled common passwords, lower-cased and read-only (G233). */
export const COMMON_PASSWORDS = readOnlySet(ENTRIES);
