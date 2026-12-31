import tseslint from 'typescript-eslint';

export default tseslint.config(
    tseslint.configs.recommendedTypeChecked,
    {
        languageOptions: { parserOptions: { projectService: true } },
        rules: {
            curly: 'error',
            eqeqeq: 'error',
            '@typescript-eslint/no-floating-promises': 'error',
        },
    },
);
