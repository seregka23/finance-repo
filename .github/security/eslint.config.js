import parser from '@typescript-eslint/parser';
import security from 'eslint-plugin-security';

export default [{
  files: ['**/*.ts'],
  languageOptions: { parser },
  plugins: { security },
  rules: security.configs.recommended.rules,
}];
