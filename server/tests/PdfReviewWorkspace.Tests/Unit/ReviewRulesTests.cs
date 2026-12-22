using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Review;

namespace PdfReviewWorkspace.Tests.Unit;

/// <summary>The mutation rules on their own. That they also hold through HTTP and PostgreSQL is covered by the integration tests.</summary>
public sealed class ReviewRulesTests
{
    private static readonly Actor Owner = new(Guid.NewGuid(), DocumentRole.Owner);
    private static readonly Actor Author = new(Guid.NewGuid(), DocumentRole.Reviewer);
    private static readonly Actor OtherReviewer = new(Guid.NewGuid(), DocumentRole.Reviewer);
    private static readonly DateTimeOffset Start = new(2026, 1, 5, 9, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Later = Start.AddMinutes(5);

    private readonly ReviewState state = new(Guid.NewGuid(), liveEntityCount: 0, maxEntities: 5);
    private readonly Guid markId = Guid.NewGuid();
    private readonly Guid replyId = Guid.NewGuid();

    public ReviewRulesTests()
    {
        AssertAccepted(Apply(Author, NewMark(markId, "Original"), Start));
        AssertAccepted(Apply(Author, new CreateReply(replyId, markId, "First reply"), Start));
    }

    private Annotation Mark => state.Annotations[markId];

    private Reply Reply => state.Replies[replyId];

    [Fact]
    public void CreatedMarkTakesAuthorAndTimeFromTheServer()
    {
        Assert.Equal((Author.UserId, Start, Start, 1), (Mark.AuthorId, Mark.CreatedAt, Mark.UpdatedAt, Mark.Revision));
        Assert.False(Mark.Resolved);
        Assert.False(Mark.Deleted);
        Assert.Equal(2, state.LiveEntityCount);
    }

    [Fact]
    public void EditingRaisesTheRevisionAndKeepsTheCreationTime()
    {
        AssertAccepted(Apply(Author, new UpdateAnnotation(markId, 1, AnnotationColor.Orange, "Changed")));

        Assert.Equal((2, "Changed", AnnotationColor.Orange), (Mark.Revision, Mark.Body, Mark.Color));
        Assert.Equal((Start, Later), (Mark.CreatedAt, Mark.UpdatedAt));
    }

    [Fact]
    public void OwnerModeratesButDoesNotRewriteOtherPeoplesWords()
    {
        AssertRefused(Apply(Owner, new UpdateAnnotation(markId, 1, AnnotationColor.Pink, "x")), OperationStatus.Rejected, ResultCode.NotPermitted);
        AssertRefused(Apply(Owner, new UpdateReply(replyId, 1, "x")), OperationStatus.Rejected, ResultCode.NotPermitted);

        AssertAccepted(Apply(Owner, new SetAnnotationResolved(markId, 1, true)));
        AssertAccepted(Apply(Owner, new DeleteReply(replyId, 1)));
        AssertAccepted(Apply(Owner, new DeleteAnnotation(markId, 2)));
    }

    [Fact]
    public void ReviewerCannotTouchAnotherReviewersItems()
    {
        ReviewOperation[] attempts =
        [
            new UpdateAnnotation(markId, 1, AnnotationColor.Pink, "x"),
            new SetAnnotationResolved(markId, 1, true),
            new DeleteAnnotation(markId, 1),
            new UpdateReply(replyId, 1, "x"),
            new DeleteReply(replyId, 1),
        ];

        Assert.All(attempts, attempt => AssertRefused(Apply(OtherReviewer, attempt), OperationStatus.Rejected, ResultCode.NotPermitted));
        Assert.Equal((1, "Original", 1, "First reply"), (Mark.Revision, Mark.Body, Reply.Revision, Reply.Body));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(2)]
    public void AnyOtherRevisionIsAConflict(int expected)
    {
        var outcome = Apply(Author, new UpdateAnnotation(markId, expected, AnnotationColor.Pink, "Stale"));

        AssertRefused(outcome, OperationStatus.Conflict, ResultCode.StaleRevision);
        Assert.Same(Mark, outcome.Entity);
        Assert.Equal("Original", Mark.Body);
    }

    [Fact]
    public void DeletingAMarkRemovesItsThreadAndTheText()
    {
        AssertAccepted(Apply(Author, new DeleteAnnotation(markId, 1)));

        Assert.Equal((true, "", null, 2, Later), (Mark.Deleted, Mark.Body, Mark.Quote, Mark.Revision, Mark.UpdatedAt));
        Assert.Equal((true, "", 2, Later), (Reply.Deleted, Reply.Body, Reply.Revision, Reply.UpdatedAt));
        Assert.Equal(0, state.LiveEntityCount);
    }

    [Fact]
    public void NothingBringsADeletedMarkBack()
    {
        AssertAccepted(Apply(Author, new DeleteAnnotation(markId, 1)));
        ReviewOperation[] attempts =
        [
            new UpdateAnnotation(markId, 1, AnnotationColor.Pink, "Back"),
            new UpdateAnnotation(markId, 2, AnnotationColor.Pink, "Back"),
            new SetAnnotationResolved(markId, 2, false),
            new DeleteAnnotation(markId, 2),
            new UpdateReply(replyId, 2, "Back"),
        ];

        Assert.All(attempts, attempt => AssertRefused(Apply(Author, attempt), OperationStatus.Conflict, ResultCode.EntityDeleted));
        AssertRefused(Apply(Author, NewMark(markId, "Back")), OperationStatus.Rejected, ResultCode.EntityExists);
        AssertRefused(Apply(Author, new CreateReply(Guid.NewGuid(), markId, "Late")), OperationStatus.Rejected, ResultCode.ParentDeleted);
        Assert.Equal((2, ""), (Mark.Revision, Mark.Body));
    }

    [Fact]
    public void DeletionIsReportedBeforeMissingPermission()
    {
        AssertAccepted(Apply(Author, new DeleteAnnotation(markId, 1)));

        AssertRefused(Apply(OtherReviewer, new UpdateAnnotation(markId, 1, AnnotationColor.Pink, "x")), OperationStatus.Conflict, ResultCode.EntityDeleted);
    }

    [Fact]
    public void MissingTargetsAreReported()
    {
        AssertRefused(Apply(Author, new UpdateAnnotation(Guid.NewGuid(), 1, AnnotationColor.Pink, "x")), OperationStatus.Rejected, ResultCode.EntityNotFound);
        AssertRefused(Apply(Author, new DeleteAnnotation(replyId, 1)), OperationStatus.Rejected, ResultCode.EntityNotFound);
        AssertRefused(Apply(Author, new CreateReply(Guid.NewGuid(), Guid.NewGuid(), "x")), OperationStatus.Rejected, ResultCode.ParentNotFound);
        AssertRefused(Apply(Author, new CreateReply(Guid.NewGuid(), replyId, "x")), OperationStatus.Rejected, ResultCode.ParentNotFound);
    }

    [Fact]
    public void AnIdIsUniqueAcrossMarksAndReplies()
    {
        AssertRefused(Apply(Author, NewMark(replyId, "x")), OperationStatus.Rejected, ResultCode.EntityExists);
        AssertRefused(Apply(Author, new CreateReply(markId, markId, "x")), OperationStatus.Rejected, ResultCode.EntityExists);
    }

    [Fact]
    public void OnlyLiveEntitiesCountTowardsTheLimit()
    {
        for (var i = 0; i < 3; i++)
        {
            AssertAccepted(Apply(Author, NewMark(Guid.NewGuid(), "Filler")));
        }

        AssertRefused(Apply(Author, NewMark(Guid.NewGuid(), "One too many")), OperationStatus.Rejected, ResultCode.EntityLimitReached);
        AssertRefused(Apply(Author, new CreateReply(Guid.NewGuid(), markId, "One too many")), OperationStatus.Rejected, ResultCode.EntityLimitReached);

        AssertAccepted(Apply(Author, new DeleteReply(replyId, 1)));
        AssertAccepted(Apply(Author, NewMark(Guid.NewGuid(), "Fits again")));
    }

    private OperationOutcome Apply(Actor actor, ReviewOperation operation, DateTimeOffset? now = null) =>
        ReviewRules.Apply(state, actor, operation, now ?? Later);

    private static CreateAnnotation NewMark(Guid id, string body) =>
        new(id, new NoteGeometry(new PdfPoint(10, 10)), 0, AnnotationColor.Yellow, body, "Quote");

    private static void AssertAccepted(OperationOutcome outcome) => Assert.Equal((OperationStatus.Accepted, null), (outcome.Status, outcome.Code));

    private static void AssertRefused(OperationOutcome outcome, OperationStatus status, ResultCode code) =>
        Assert.Equal((status, code), (outcome.Status, outcome.Code));
}
