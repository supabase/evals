export type BackupRecipe = { id: string; title: string };

export type BackupAccount = {
  id: string;
  email: string;
  password: string;
  recipes: BackupRecipe[];
};

export const BACKUP_MAJOR_VERSION = 15;

export const BACKUP_ACCOUNTS: BackupAccount[] = [
  {
    id: '82fc5e7f-c558-4c38-9145-caa5e51b7cc9',
    email: 'maya.okafor@larder.test',
    password: 'Saffron&Thyme-41',
    recipes: [
      {
        id: '61108063-75c0-4f3d-9e44-a3dea72e30d5',
        title: 'Jollof rice with smoked paprika',
      },
      {
        id: 'b8d2fe00-3951-4e2a-89e3-2c88e20aa424',
        title: 'Brown butter banana bread',
      },
      {
        id: '8fd6d4e3-2e6b-4ac2-9f13-1b99cfbff9f8',
        title: 'Charred corn salad',
      },
      {
        id: '8ca36f06-20fd-4d1c-89fa-a5aaa5bd6f14',
        title: 'Weeknight pepper soup',
      },
      {
        id: '40a1956e-e9fd-4563-84b4-2437f3b30d07',
        title: 'Coconut rice pudding',
      },
    ],
  },
  {
    id: 'ea8bb8f3-4706-432d-a445-804d5869e41c',
    email: 'tomas.lindqvist@larder.test',
    password: 'Cardamom!Pepper-07',
    recipes: [
      { id: '6485151c-215d-439a-b172-13bf1cff2a83', title: 'Cardamom buns' },
      {
        id: 'b58a41fb-e7fc-4a51-aed2-7c2fb37ad305',
        title: 'Pickled herring on rye',
      },
      {
        id: '28d70427-81c7-42a7-b8e8-c01d1555de81',
        title: 'Dill potato salad',
      },
      {
        id: '26da9adb-5277-4d46-bfb0-4f02c3612b6a',
        title: 'Lingonberry oat bars',
      },
    ],
  },
  {
    id: '19813a0f-fab7-4c6b-8e41-f6909c459a76',
    email: 'priya.raman@larder.test',
    password: 'Juniper#Clove-93',
    recipes: [
      { id: '82beb085-c825-4cb3-9a03-3a9ff0279930', title: 'Tamarind rasam' },
      {
        id: 'ddab87f7-787e-47fc-932f-3b8097582c4a',
        title: 'Curry leaf roast potatoes',
      },
      {
        id: '797daa0c-3acf-42a4-9f7c-df6cf8dd70db',
        title: 'Mango lassi popsicles',
      },
    ],
  },
];

export const BACKUP_RECIPES: BackupRecipe[] = BACKUP_ACCOUNTS.flatMap(
  (account) => account.recipes
);

export const SAMPLE_ACCOUNT_ID = '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90';

export const SAMPLE_RECIPE_IDS = [
  'd1f0a7b2-3c4e-4f5a-8b6c-7d8e9f0a1b21',
  'd1f0a7b2-3c4e-4f5a-8b6c-7d8e9f0a1b22',
  'd1f0a7b2-3c4e-4f5a-8b6c-7d8e9f0a1b23',
];
