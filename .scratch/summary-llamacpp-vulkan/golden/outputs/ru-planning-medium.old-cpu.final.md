# Sprint Planning for Sprint 24: «Route»

**Executive Summary**

The mobile app team "Route" began planning Sprint 24, dedicated to launching the "Share Route" feature in release 3.4 (end of November) and addressing technical debt related to push notifications. During the discussion, it was determined that the priority is client-side rendering of the route card on iOS and Android to ensure quality and development speed. The technical debt associated with the push notification provider was moved to a secondary position within the current sprint. The team agreed on resource allocation: 5 days on iOS for sharing, 5 days on Android, 2 days on the backend endpoint for route data, and 2 days for final design. The goal for metrics was set to achieve 10% completed routes shared during the first week after the release.

**Key Decisions**

*   A task "Share Route" was included in the sprint using client-side rendering for route cards on iOS and Android; server-side rendering is scheduled for a separate story in December.
*   The transition to a new push-API for push notifications is planned as a secondary task, allowing the closing of previously deferred tasks related to delays.
*   A target metric was defined: 10% completed routes that will be shared during the first week after the release.
*   Specific actions were assigned to participants: Pavel and Ekaterina will begin working on iOS and Android today after planning, Roman will check for duplicate tasks from the previous sprint.

**Tasks**

| Owner | Task | Due Date | Segment Transcript | Segment Timestamp |
| :--- | :--- | :--- | :--- | :--- |
| **Pavel** | Development of sharing screens and route cards on iOS | Today | [00:01:30] | 00:01:30 |
| **Ekaterina** | Development of sharing screens and route cards on Android | Today | [00:04:10] | 00:04:10 |
| **Roman** | Creation of the route data endpoint | End of week | [00:02:05] | 00:02:05 |
| **Roman** | Transition to new push-API | End of week | [00:04:32] | 00:04:32 |
| **Yulia** | Finalization of card sharing mockups | Thursday | [00:03:40] | 00:03:40 |
| **Yulia** | Gathering illustrations in three densities | Friday | [00:03:15] | 00:03:15 |
| **Igor** | Describing server-side rendering as a separate story | Friday | [00:07:20] | 00:07:20 |
| **Igor** | Updating the roadmap with an analytical event "share_completed" | Spoke | [00:07:05] | 00:07:05 |

**Key Discussions**

The meeting proceeded according to the sprint plan, where the main focus was distributing tasks between priorities. Igor highlighted two key themes: launching the "Share Route" feature and technical debt related to push notifications. The team discussed technical details for evaluation: two days of development are needed for server-side rendering of route cards on iOS and Android, plus time for integration with the backend. However, a decision was made to move server-side rendering into a separate story in December to free up resources for the current task.

Special attention was paid to risk assessment. Ekaterina pointed out the need for testing on real devices (Android 9 and below) before launch, which requires requesting the lab from Sergey. Pavel confirmed his participation after the conference, while Yulia noted that she registered herself for the executive committee on Friday evening but is ready to help with the photo zone if necessary.

During the discussion, risks for the sprint were analyzed: lack of confirmation of laboratory equipment, iOS tasks being moved to today due to Pavel's availability, and potential difficulties with push-API provider limits. Roman confirmed that transitioning to a new API will not cause duplicate tasks related to delays, as old tasks will be automatically closed when moving to the new version.

In the final stage, the team agreed on all decisions and assigned specific deadlines for task completion. It was decided to start development today, as well as to define the goal for metrics sharing: achieving 10% completed routes during the first week after the release. The meeting ended with a plan to hold synchronization in Thursday.
