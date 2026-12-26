-- DropForeignKey
ALTER TABLE "FollowupStep" DROP CONSTRAINT "FollowupStep_templateId_fkey";

-- AddForeignKey
ALTER TABLE "FollowupStep" ADD CONSTRAINT "FollowupStep_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "EmailTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
