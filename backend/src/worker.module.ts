import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ApiErrorFilter } from './auth/api-error.filter.js';
import { AuthService } from './auth/auth.service.js';
import { ApiAuthGuard } from './auth/api-auth.guard.js';
import { AuthController } from './auth/auth.controller.js';
import { HouseholdAccessService } from './households/household-access.service.js';
import { HouseholdGuard } from './households/household.guard.js';
import { HouseholdsController } from './households/households.controller.js';
import { HouseholdsService } from './households/households.service.js';
import { AppModule } from './app.module.js';
import { PrismaService } from './database/prisma.service.js';
import {
  CategoriesController,
  CategoryService,
} from './categories/categories.js';
import {
  WorkspaceController,
  WorkspaceService,
} from './workspace/workspace.js';
import {
  InfrastructureProbeController,
  InfrastructureProbeService,
} from './infrastructure-probe.controller.js';
import { TransactionsController } from './transactions/transactions.controller.js';
import { TransactionsService } from './transactions/transactions.service.js';
import { PostingRepository } from './transactions/posting.repository.js';
import { AccountsController } from './accounts/accounts.controller.js';
import { AccountsService } from './accounts/accounts.service.js';
import { AccountsRepository } from './accounts/accounts.repository.js';
import { ReservesController, ReservesService } from './reserves/reserves.js';
import { PlansController, PlansService } from './plans/plans.js';
import { PlannedExpensesController } from './planned-expenses/planned-expenses.controller.js';
import { PlannedExpensesService } from './planned-expenses/planned-expenses.service.js';
import { RecurringTransactionsController } from './recurring-transactions/recurring-transactions.controller.js';
import { RecurringTransactionsService } from './recurring-transactions/recurring-transactions.service.js';
import { ReportsController, ReportsService } from './reports/reports.js';
import {
  EXTRACTION_KEY,
  ExtractionController,
  ExtractionService,
} from './imports/extraction.js';
import {
  CATEGORY_DECISION_CONFIG,
  CategoryDecisionService,
  type CategoryDecisionConfig,
} from './decisions/category-decision.js';
import {
  ImportReviewController,
  ImportReviewService,
} from './imports/import-review.js';
import { FeedbackController, FeedbackService } from './feedback/feedback.js';
import { FEEDBACK_TOKEN } from './feedback/feedback-github.js';
import { FeedbackScreenshotsService } from './feedback/feedback-screenshots.service.js';
import { DATABASE, HealthController } from './health.controller.js';

@Module({
  imports: [AppModule],
  controllers: [HealthController],
})
export class WorkerModule {
  static register(
    database: D1Database,
    probeEnabled = false,
    extractionKey: string | null = null,
    decisionConfig: CategoryDecisionConfig = {},
    feedbackToken: string | null = null,
  ): DynamicModule {
    return {
      module: WorkerModule,
      controllers: [
        AuthController,
        HouseholdsController,
        WorkspaceController,
        CategoriesController,
        TransactionsController,
        AccountsController,
        ReservesController,
        PlansController,
        PlannedExpensesController,
        RecurringTransactionsController,
        ReportsController,
        ExtractionController,
        ImportReviewController,
        FeedbackController,
        ...(probeEnabled ? [InfrastructureProbeController] : []),
      ],
      providers: [
        { provide: DATABASE, useValue: database },
        PrismaService,
        AuthService,
        HouseholdAccessService,
        HouseholdsService,
        WorkspaceService,
        CategoryService,
        TransactionsService,
        PostingRepository,
        AccountsService,
        AccountsRepository,
        ReservesService,
        PlansService,
        PlannedExpensesService,
        RecurringTransactionsService,
        ReportsService,
        ExtractionService,
        ImportReviewService,
        FeedbackScreenshotsService,
        FeedbackService,
        { provide: FEEDBACK_TOKEN, useValue: feedbackToken },
        CategoryDecisionService,
        { provide: CATEGORY_DECISION_CONFIG, useValue: decisionConfig },
        { provide: EXTRACTION_KEY, useValue: extractionKey },
        { provide: APP_FILTER, useClass: ApiErrorFilter },
        { provide: APP_GUARD, useClass: ApiAuthGuard },
        { provide: APP_GUARD, useClass: HouseholdGuard },
        ...(probeEnabled ? [InfrastructureProbeService] : []),
      ],
    };
  }
}
