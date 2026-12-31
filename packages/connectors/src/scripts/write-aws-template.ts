import { writeFileSync } from 'node:fs';
import { awsTemplate } from '../onboarding/aws.js';
import { checkPlatformIdentity } from '../onboarding/platform.js';

/**
 * Writes the customer template to host in S3 (AWS_TEMPLATE_URL). Run again whenever the template or
 * the role CloudOpt uses changes:
 *   node packages/connectors/dist/scripts/write-aws-template.js <AWS_PLATFORM_ROLE_ARN> <file>
 */
const [awsPrincipalArn, file] = process.argv.slice(2);
if (!awsPrincipalArn || !file) {
  process.stderr.write('Usage: write-aws-template.js <AWS_PLATFORM_ROLE_ARN> <file>\n');
  process.exit(1);
}
checkPlatformIdentity({ awsPrincipalArn });
writeFileSync(file, JSON.stringify(awsTemplate({ awsPrincipalArn }), null, 2) + '\n');
process.stdout.write(`Written: ${file}\n`);
