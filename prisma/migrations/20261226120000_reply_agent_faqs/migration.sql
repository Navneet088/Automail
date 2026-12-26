-- AlterTable
ALTER TABLE "EmailMessage" ADD COLUMN     "headers" JSONB;

-- CreateTable
CREATE TABLE "Faq" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "category" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Faq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "connectedAccountId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "emailMessageId" TEXT,
    "sender" TEXT NOT NULL,
    "senderName" TEXT,
    "subject" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'query',
    "language" TEXT NOT NULL DEFAULT 'en',
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "skipReason" TEXT,
    "needsReply" BOOLEAN NOT NULL DEFAULT true,
    "isAlert" BOOLEAN NOT NULL DEFAULT false,
    "alertAt" TIMESTAMP(3),
    "alertAcknowledgedAt" TIMESTAMP(3),
    "summary" TEXT,
    "model" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplyDraft" (
    "id" TEXT NOT NULL,
    "logId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "subject" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "bodyHtml" TEXT,
    "originalBody" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'pending_approval',
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "sentMessageId" TEXT,
    "sendError" TEXT,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "faqId" TEXT,
    "editedByUser" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplyDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Faq_userId_isActive_idx" ON "Faq"("userId", "isActive");

-- CreateIndex
CREATE INDEX "Faq_userId_updatedAt_idx" ON "Faq"("userId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailLog_emailMessageId_key" ON "EmailLog"("emailMessageId");

-- CreateIndex
CREATE INDEX "EmailLog_userId_receivedAt_idx" ON "EmailLog"("userId", "receivedAt");

-- CreateIndex
CREATE INDEX "EmailLog_userId_status_idx" ON "EmailLog"("userId", "status");

-- CreateIndex
CREATE INDEX "EmailLog_userId_category_idx" ON "EmailLog"("userId", "category");

-- CreateIndex
CREATE INDEX "EmailLog_status_createdAt_idx" ON "EmailLog"("status", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_userId_alertAcknowledgedAt_idx" ON "EmailLog"("userId", "alertAcknowledgedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailLog_connectedAccountId_messageId_key" ON "EmailLog"("connectedAccountId", "messageId");

-- CreateIndex
CREATE UNIQUE INDEX "ReplyDraft_logId_key" ON "ReplyDraft"("logId");

-- CreateIndex
CREATE INDEX "ReplyDraft_userId_status_idx" ON "ReplyDraft"("userId", "status");

-- CreateIndex
CREATE INDEX "ReplyDraft_userId_updatedAt_idx" ON "ReplyDraft"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "Faq" ADD CONSTRAINT "Faq_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_emailMessageId_fkey" FOREIGN KEY ("emailMessageId") REFERENCES "EmailMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_logId_fkey" FOREIGN KEY ("logId") REFERENCES "EmailLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_faqId_fkey" FOREIGN KEY ("faqId") REFERENCES "Faq"("id") ON DELETE SET NULL ON UPDATE CASCADE;
