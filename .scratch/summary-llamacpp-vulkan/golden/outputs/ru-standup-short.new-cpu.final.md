# Demonstration of the "Aurora" System and Implementation of New Features

**Executive Summary**
During the Aurora team's standup on October 14, tasks related to preparing for the system demonstration were discussed with the client. Participants identified priority actions: Dmitry completed the migration of the orders table to partitioning and plans to close ticket PAY-118 after passing the load test by adding an index on the creation date to accelerate queries; Sergey will prepare a load test script and anonymization script for the demonstration; Olga will fix the bug in the order filter regarding the date, as well as complete the release of the new details order screen with placeholder icons by Friday. It was also noted during the meeting that Olga proposed to explain the new state manager on Friday for fifteen minutes.

**Key Decisions**
*   **Dmitry:** The migration of the orders table to partitioning is completed; the ticket PAY-118 is planned to be closed after passing the load test; an index on the creation date has been added to improve performance.
*   **Sergey:** A load test was conducted with a plan to add a second node to eliminate slowdowns during prolonged operation; the data anonymization script has been updated under the new schema.
*   **Olga:** The bug in the order filter resetting the date has been fixed through manual resolution; the new details order screen is ready for release with placeholder icons (until Friday, if not provided by the designer).
*   **Anna:** The agenda has been approved, including the discussion of the new state manager on Friday.

**Tasks**

| Responsible | Task | Deadline | Audio Segment | Segment Code |
| :--- | :--- | :--- | :--- | :--- |
| Dmitry | Complete the migration of the orders table to partitioning and run it on the stage | Today | [00:00:20] | 00:00:20 |
| Dmitry | Add an index on the creation date and close ticket PAY-118 | Today | [00:00:20] | 00:00:20 |
| Sergey | Conduct a load test and update the data anonymization script under the new schema | Today | [00:01:43] | 00:01:43 |
| Olga | Fix the bug in the order filter regarding the date and complete the release of the new details order screen with placeholder icons | Today | [00:01:43] | 00:01:43 |
| Anna | Prepare a demonstration scenario for the client (new screen, history, reports) by Wednesday | By Wednesday | [00:03:05] | 00:03:05 |
| Olga | Explain the new state manager on Friday for fifteen minutes | Friday | [00:04:05] | 00:04:05 |
