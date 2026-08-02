// Fixed name lists for the seeded Care Navigators (data-platform design:
// Starting Data: Archive and Seed > Seed generator, master-data step 8;
// Module Map > Scripts `scripts/seed/names.js`).
//
// A seeded Care Navigator's name is one given name and one surname drawn
// from these lists with the seed PRNG. The surnames are invented, so no
// composed name is a real person's full name. No given name is an ordinary
// English word, so a phrase-bank sentence never reads as holding a name.
// Test data only.
// @spec DATA-SEED-017

/** Given names. */
export const GIVEN_NAMES = Object.freeze([
  'Adaeze',
  'Bryony',
  'Callum',
  'Dariela',
  'Emeka',
  'Farida',
  'Gideon',
  'Hollis',
  'Imani',
  'Jovan',
  'Kiran',
  'Leonie',
  'Marisol',
  'Nadim',
  'Oriana',
  'Priya',
  'Quentin',
  'Rosalind',
  'Soren',
  'Tamsin',
  'Valentina',
  'Wendell',
  'Yusuf',
  'Zelda',
]);

/** Invented surnames. */
export const SURNAMES = Object.freeze([
  'Ashgrove',
  'Brindlecombe',
  'Calderwick',
  'Dunmarrow',
  'Ellingsby',
  'Fenwarden',
  'Glenhallow',
  'Harrowmede',
  'Ivelstone',
  'Kestrelby',
  'Larkspurne',
  'Merriwold',
  'Northfallow',
  'Oakhaventon',
  'Pellingrove',
  'Quillmarsh',
  'Rookesbury',
  'Stavenholt',
  'Thistlewaite',
  'Wrenfordly',
]);
